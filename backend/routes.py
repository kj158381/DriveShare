from datetime import UTC, date, datetime, timedelta
import json
import math
import secrets
import firebase_admin
from flask import Blueprint, current_app, request, jsonify
from firebase_admin import auth as firebase_auth, credentials
from firebase_admin.exceptions import FirebaseError
from google.auth.exceptions import DefaultCredentialsError
from flask_jwt_extended import create_access_token, jwt_required, get_jwt_identity
from sqlalchemy import or_, update
from sqlalchemy.exc import IntegrityError
from werkzeug.security import check_password_hash, generate_password_hash
from models import (
    db, User, OwnerProfile, Vehicle, Favorite, VehicleUnavailablePeriod, Booking,
    TrackerDevice, VehicleLocation, FirebaseIdentity,
)

api = Blueprint("api", __name__)

def expire_pending_bookings():
    expiry_hours = current_app.config["BOOKING_PENDING_EXPIRY_HOURS"]
    cutoff = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=expiry_hours)
    expired_count = Booking.query.filter(
        Booking.status == "pending",
        Booking.created_at < cutoff,
    ).update({Booking.status: "expired"}, synchronize_session=False)
    if expired_count:
        db.session.commit()


def lock_vehicle_schedule(vehicle_id):
    db.session.execute(
        update(Vehicle).where(Vehicle.id == vehicle_id).values(id=Vehicle.id)
    )
    return db.session.get(Vehicle, vehicle_id)


def parse_optional_int_query(name, minimum, maximum=None):
    value = request.args.get(name)
    if value in (None, ""):
        return None
    try:
        parsed = int(value)
    except ValueError as error:
        raise ValueError(f"{name.replace('_', ' ').capitalize()} must be a whole number.") from error
    if parsed < minimum or (maximum is not None and parsed > maximum):
        bound = f"between {minimum} and {maximum}" if maximum is not None else f"at least {minimum}"
        raise ValueError(f"{name.replace('_', ' ').capitalize()} must be {bound}.")
    return parsed


def parse_vehicle_fields(data):
    if not isinstance(data, dict):
        raise ValueError("Vehicle details must be an object.")
    required = ("title", "brand", "model", "year", "city", "price_per_day")
    if any(data.get(field) in (None, "") for field in required):
        raise ValueError("Please complete all required vehicle fields.")

    text_limits = {
        "title": 160, "brand": 80, "model": 80, "city": 100,
        "transmission": 30, "fuel": 30, "image_url": 500,
    }
    fields = {}
    for field, limit in text_limits.items():
        value = data.get(field, "Manual" if field == "transmission" else "Petrol" if field == "fuel" else "")
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise ValueError(f"{field.replace('_', ' ').capitalize()} is invalid or too long.")
        if field in required and not value.strip():
            raise ValueError(f"{field.replace('_', ' ').capitalize()} is required.")
        fields[field] = value.strip()

    for field, default in (("year", None), ("price_per_day", None), ("seats", 5)):
        value = data.get(field, default)
        if isinstance(value, bool):
            raise ValueError("Year, daily price or seat count is outside the allowed range.")
        try:
            number = int(value)
        except (TypeError, ValueError):
            raise ValueError("Year, daily price or seat count is outside the allowed range.")
        if isinstance(value, float) and not value.is_integer():
            raise ValueError("Year, daily price or seat count is outside the allowed range.")
        fields[field] = number
    if (
        fields["year"] < 1950 or fields["year"] > date.today().year + 1
        or fields["price_per_day"] <= 0 or not 1 <= fields["seats"] <= 20
    ):
        raise ValueError("Year, daily price or seat count is outside the allowed range.")

    description = data.get("description", "")
    if not isinstance(description, str) or len(description) > 5000:
        raise ValueError("Description must be at most 5,000 characters.")
    fields["description"] = description.strip()
    return fields


@api.post("/auth/register")
def register():
    data = request.get_json(silent=True) or {}
    name, email, password = (data.get("name") or "").strip(), (data.get("email") or "").lower().strip(), data.get("password") or ""
    if not name or not email or len(password) < 8:
        return jsonify(error="Name, valid email and password (at least 8 characters) are required."), 400
    role = data.get("role", "customer")
    if role not in ("customer", "owner"):
        return jsonify(error="Choose either a customer or owner account."), 400
    if User.query.filter_by(email=email).first():
        return jsonify(error="An account with this email already exists."), 409
    user = User(name=name, email=email, role=role)
    user.set_password(password)
    if role == "owner":
        profile = data.get("owner_profile") or {}
        if not isinstance(profile, dict):
            return jsonify(error="Owner details must be an object."), 400
        user.owner_profile = OwnerProfile(
            business_name=str(profile.get("business_name") or "").strip()[:120],
            phone=str(profile.get("phone") or "").strip()[:40],
            city=str(profile.get("city") or "").strip()[:100],
            bio=str(profile.get("bio") or "").strip()[:500],
        )
    db.session.add(user)
    db.session.commit()
    token = create_access_token(identity=str(user.id))
    return jsonify(access_token=token, user=user.public()), 201

@api.post("/auth/login")
def login():
    data = request.get_json(silent=True) or {}
    user = User.query.filter_by(email=(data.get("email") or "").lower().strip()).first()
    if not user or not user.check_password(data.get("password") or ""):
        return jsonify(error="Incorrect email or password."), 401
    return jsonify(access_token=create_access_token(identity=str(user.id)), user=user.public())

@api.post("/auth/firebase")
def firebase_login():
    data = request.get_json(silent=True) or {}
    id_token = data.get("id_token")
    role = data.get("role", "customer")
    if role not in ("customer", "owner"):
        return jsonify(error="Choose either a customer or owner account."), 400
    owner_profile = data.get("owner_profile") or {}
    if not isinstance(owner_profile, dict):
        return jsonify(error="Owner details must be an object."), 400
    project_id = current_app.config.get("FIREBASE_PROJECT_ID")
    if not isinstance(id_token, str) or not id_token:
        return jsonify(error="A Firebase ID token is required."), 400
    if not project_id:
        return jsonify(error="Google sign-in is not configured on the server."), 503

    try:
        firebase_app = firebase_admin.get_app(project_id)
    except ValueError:
        try:
            service_account_json = current_app.config.get("FIREBASE_SERVICE_ACCOUNT_JSON") or ""
            if service_account_json:
                try:
                    service_account_info = json.loads(service_account_json)
                    firebase_credential = credentials.Certificate(service_account_info)
                except (TypeError, ValueError, json.JSONDecodeError):
                    current_app.logger.exception("Firebase service-account JSON is invalid.")
                    return jsonify(error="Google sign-in server credentials are invalid. Check the Firebase service account configuration."), 503
            else:
                firebase_credential = credentials.ApplicationDefault()

            firebase_app = firebase_admin.initialize_app(
                firebase_credential,
                options={"projectId": project_id},
                name=project_id,
            )
        except (DefaultCredentialsError, ValueError):
            current_app.logger.exception("Firebase Admin could not initialize.")
            return jsonify(error="Firebase server credentials are not configured correctly."), 503

    try:
        claims = firebase_auth.verify_id_token(id_token, app=firebase_app, check_revoked=True)
    except DefaultCredentialsError:
        return jsonify(error="Firebase server credentials are not configured."), 503
    except (firebase_auth.InvalidIdTokenError, firebase_auth.ExpiredIdTokenError,
            firebase_auth.RevokedIdTokenError, firebase_auth.UserDisabledError, ValueError):
        return jsonify(error="The Google sign-in token is invalid or expired."), 401
    except FirebaseError:
        return jsonify(error="Firebase token verification is temporarily unavailable."), 503

    firebase_claims = claims.get("firebase") or {}
    email = (claims.get("email") or "").lower().strip()
    if (
        firebase_claims.get("sign_in_provider") != "google.com"
        or not claims.get("email_verified")
        or not email
    ):
        return jsonify(error="A verified Google account is required."), 401

    identity = FirebaseIdentity.query.filter_by(firebase_uid=claims["uid"]).first()
    user = identity.user if identity else User.query.filter_by(email=email).first()
    if not user:
        user = User(
            name=(claims.get("name") or email.split("@", 1)[0])[:120],
            email=email,
            role=role,
        )
        user.set_password(secrets.token_urlsafe(48))
        if role == "owner":
            user.owner_profile = OwnerProfile(
                business_name=str(owner_profile.get("business_name") or "").strip()[:120],
                phone=str(owner_profile.get("phone") or "").strip()[:40],
                city=str(owner_profile.get("city") or "").strip()[:100],
                bio=str(owner_profile.get("bio") or "").strip()[:500],
            )
        db.session.add(user)
        db.session.flush()
    elif user.role == "customer" and role == "owner":
        user.role = "owner"
        user.owner_profile = OwnerProfile(
            business_name=str(owner_profile.get("business_name") or "").strip()[:120],
            phone=str(owner_profile.get("phone") or "").strip()[:40],
            city=str(owner_profile.get("city") or "").strip()[:100],
            bio=str(owner_profile.get("bio") or "").strip()[:500],
        )
    if not identity:
        db.session.add(FirebaseIdentity(firebase_uid=claims["uid"], user_id=user.id))
    db.session.commit()
    return jsonify(access_token=create_access_token(identity=str(user.id)), user=user.public())

@api.get("/auth/me")
@jwt_required()
def me():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify(error="User not found."), 404
    return jsonify(user=user.public())

@api.patch("/auth/me")
@jwt_required()
def update_me():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify(error="User not found."), 404
    data = request.get_json(silent=True) or {}
    if "name" in data:
        name = str(data["name"]).strip()
        if not name or len(name) > 120:
            return jsonify(error="Name must be between 1 and 120 characters."), 400
        user.name = name
    if "role" in data and data["role"] != user.role:
        if user.role != "customer" or data["role"] != "owner":
            return jsonify(error="Accounts can only be upgraded from customer to owner."), 400
        user.role = "owner"
        user.owner_profile = OwnerProfile()
    if user.role == "owner" and "owner_profile" in data:
        profile = data["owner_profile"]
        if not isinstance(profile, dict):
            return jsonify(error="Owner details must be an object."), 400
        if not user.owner_profile:
            user.owner_profile = OwnerProfile()
        for key, limit in (("business_name", 120), ("phone", 40), ("city", 100), ("bio", 500)):
            if key in profile:
                setattr(user.owner_profile, key, str(profile[key]).strip()[:limit])
    db.session.commit()
    return jsonify(user=user.public())

@api.get("/vehicles")
def vehicles():
    query = Vehicle.query.filter_by(is_active=True)
    city = (request.args.get("city") or "").strip()
    search = (request.args.get("q") or "").strip()
    try:
        minimum_price = parse_optional_int_query("min_price", 0)
        maximum_price = parse_optional_int_query("max_price", 0)
        minimum_seats = parse_optional_int_query("seats", 1, 20)
        if minimum_price is not None and maximum_price is not None and minimum_price > maximum_price:
            raise ValueError("Minimum price cannot exceed maximum price.")

        fuel = (request.args.get("fuel") or "").strip()
        transmission = (request.args.get("transmission") or "").strip()
        if fuel and fuel.lower() not in {"petrol", "diesel", "electric", "hybrid"}:
            raise ValueError("Choose a valid fuel type.")
        if transmission and transmission.lower() not in {"manual", "automatic"}:
            raise ValueError("Choose a valid transmission.")

        start_value = request.args.get("start_date")
        end_value = request.args.get("end_date")
        if bool(start_value) != bool(end_value):
            raise ValueError("Provide both start_date and end_date to filter availability.")
        start = date.fromisoformat(start_value) if start_value else None
        end = date.fromisoformat(end_value) if end_value else None
        if start and (start < date.today() or end < start):
            raise ValueError("Choose a valid future availability date range.")
    except ValueError as error:
        return jsonify(error=str(error)), 400

    if city:
        query = query.filter(Vehicle.city.ilike(f"%{city}%"))
    if search:
        term = f"%{search}%"
        query = query.filter(or_(
            Vehicle.title.ilike(term),
            Vehicle.brand.ilike(term),
            Vehicle.model.ilike(term),
            Vehicle.fuel.ilike(term),
        ))
    if minimum_price is not None:
        query = query.filter(Vehicle.price_per_day >= minimum_price)
    if maximum_price is not None:
        query = query.filter(Vehicle.price_per_day <= maximum_price)
    if minimum_seats is not None:
        query = query.filter(Vehicle.seats >= minimum_seats)
    if fuel:
        query = query.filter(Vehicle.fuel.ilike(fuel))
    if transmission:
        query = query.filter(Vehicle.transmission.ilike(transmission))

    if start:
        expire_pending_bookings()
        unavailable_vehicle_ids = db.session.query(VehicleUnavailablePeriod.vehicle_id).filter(
            VehicleUnavailablePeriod.start_date <= end,
            VehicleUnavailablePeriod.end_date >= start,
        )
        booked_vehicle_ids = db.session.query(Booking.vehicle_id).filter(
            Booking.status.in_(("pending", "confirmed")),
            Booking.start_date <= end,
            Booking.end_date >= start,
        )
        query = query.filter(
            ~Vehicle.id.in_(unavailable_vehicle_ids),
            ~Vehicle.id.in_(booked_vehicle_ids),
        )
    return jsonify(vehicles=[v.public() for v in query.order_by(Vehicle.created_at.desc()).all()])


@api.get("/favorites")
@jwt_required()
def favorite_vehicles():
    user_id = int(get_jwt_identity())
    favorites = (
        Favorite.query.join(Vehicle)
        .filter(Favorite.user_id == user_id, Vehicle.is_active.is_(True))
        .order_by(Favorite.created_at.desc())
        .all()
    )
    return jsonify(vehicles=[favorite.vehicle.public() for favorite in favorites])


@api.post("/favorites/<int:vehicle_id>")
@jwt_required()
def add_favorite(vehicle_id):
    user_id = int(get_jwt_identity())
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle or not vehicle.is_active:
        return jsonify(error="Vehicle is unavailable."), 404

    favorite = Favorite.query.filter_by(user_id=user_id, vehicle_id=vehicle_id).first()
    if favorite:
        return jsonify(vehicle=vehicle.public()), 200

    db.session.add(Favorite(user_id=user_id, vehicle_id=vehicle_id))
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        if Favorite.query.filter_by(user_id=user_id, vehicle_id=vehicle_id).first():
            return jsonify(vehicle=vehicle.public()), 200
        raise
    return jsonify(vehicle=vehicle.public()), 201


@api.delete("/favorites/<int:vehicle_id>")
@jwt_required()
def remove_favorite(vehicle_id):
    user_id = int(get_jwt_identity())
    Favorite.query.filter_by(user_id=user_id, vehicle_id=vehicle_id).delete()
    db.session.commit()
    return jsonify(message="Vehicle removed from saved cars.")


@api.post("/vehicles")
@jwt_required()
def create_vehicle():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify(error="User not found."), 404
    if user.role != "owner":
        return jsonify(error="Only owner accounts can create vehicle listings."), 403
    try:
        fields = parse_vehicle_fields(request.get_json(silent=True))
        vehicle = Vehicle(owner_id=user.id, **fields)
        db.session.add(vehicle)
        db.session.commit()
        return jsonify(vehicle=vehicle.public()), 201
    except ValueError as error:
        db.session.rollback()
        return jsonify(error=str(error)), 400


@api.put("/vehicles/<int:vehicle_id>")
@jwt_required()
def update_vehicle(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can edit this listing."), 403
    try:
        fields = parse_vehicle_fields(request.get_json(silent=True))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    for field, value in fields.items():
        setattr(vehicle, field, value)
    db.session.commit()
    return jsonify(vehicle=vehicle.public())


@api.delete("/vehicles/<int:vehicle_id>")
@jwt_required()
def deactivate_vehicle(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can unlist this vehicle."), 403
    if not vehicle.is_active:
        return jsonify(message="Vehicle is already unlisted.")
    expire_pending_bookings()
    active_booking = Booking.query.filter(
        Booking.vehicle_id == vehicle.id,
        Booking.status == "confirmed",
        Booking.end_date >= date.today(),
    ).first()
    if active_booking:
        return jsonify(error="A vehicle with an active or upcoming confirmed booking cannot be unlisted."), 409
    Booking.query.filter_by(vehicle_id=vehicle.id, status="pending").update(
        {Booking.status: "cancelled"}, synchronize_session=False,
    )
    vehicle.is_active = False
    db.session.commit()
    return jsonify(message="Vehicle has been unlisted.")


@api.post("/vehicles/<int:vehicle_id>/activate")
@jwt_required()
def activate_vehicle(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can relist this vehicle."), 403
    vehicle.is_active = True
    db.session.commit()
    return jsonify(vehicle=vehicle.public())

@api.get("/owner/vehicles")
@jwt_required()
def owner_vehicles():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify(error="User not found."), 404
    if user.role != "owner":
        return jsonify(error="Only owner accounts can access owner listings."), 403
    vehicles = Vehicle.query.filter_by(owner_id=user.id).order_by(Vehicle.created_at.desc()).all()
    results = []
    for vehicle in vehicles:
        result = vehicle.public()
        result["is_active"] = vehicle.is_active
        results.append(result)
    return jsonify(vehicles=results)


@api.get("/vehicles/<int:vehicle_id>/availability")
def vehicle_availability(vehicle_id):
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle or not vehicle.is_active:
        return jsonify(error="Vehicle is unavailable."), 404
    try:
        start = date.fromisoformat(request.args.get("start_date"))
        end = date.fromisoformat(request.args.get("end_date"))
    except (TypeError, ValueError):
        return jsonify(error="Provide valid start_date and end_date values."), 400
    if start < date.today() or end < start:
        return jsonify(error="Choose a valid future date range."), 400

    expire_pending_bookings()
    blocked_period = VehicleUnavailablePeriod.query.filter(
        VehicleUnavailablePeriod.vehicle_id == vehicle_id,
        VehicleUnavailablePeriod.start_date <= end,
        VehicleUnavailablePeriod.end_date >= start,
    ).first()
    overlapping_booking = Booking.query.filter(
        Booking.vehicle_id == vehicle_id,
        Booking.status.in_(("pending", "confirmed")),
        Booking.start_date <= end,
        Booking.end_date >= start,
    ).first()
    return jsonify(available=not blocked_period and not overlapping_booking)


@api.get("/vehicles/<int:vehicle_id>/unavailable-periods")
@jwt_required()
def list_unavailable_periods(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can manage unavailable dates."), 403
    periods = VehicleUnavailablePeriod.query.filter(
        VehicleUnavailablePeriod.vehicle_id == vehicle_id,
        VehicleUnavailablePeriod.end_date >= date.today(),
    ).order_by(VehicleUnavailablePeriod.start_date).all()
    return jsonify(periods=[period.public() for period in periods])


@api.post("/vehicles/<int:vehicle_id>/unavailable-periods")
@jwt_required()
def add_unavailable_period(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can manage unavailable dates."), 403
    data = request.get_json(silent=True) or {}
    try:
        start = date.fromisoformat(data.get("start_date"))
        end = date.fromisoformat(data.get("end_date"))
    except (TypeError, ValueError):
        return jsonify(error="Provide valid start_date and end_date values."), 400
    if start < date.today() or end < start:
        return jsonify(error="Choose a valid future date range."), 400

    expire_pending_bookings()
    vehicle = lock_vehicle_schedule(vehicle_id)
    if not vehicle:
        db.session.rollback()
        return jsonify(error="Vehicle not found."), 404
    overlapping_booking = Booking.query.filter(
        Booking.vehicle_id == vehicle_id,
        Booking.status.in_(("pending", "confirmed")),
        Booking.start_date <= end,
        Booking.end_date >= start,
    ).first()
    if overlapping_booking:
        db.session.rollback()
        return jsonify(error="These dates have a pending or confirmed booking and cannot be blocked."), 409
    existing_period = VehicleUnavailablePeriod.query.filter(
        VehicleUnavailablePeriod.vehicle_id == vehicle_id,
        VehicleUnavailablePeriod.start_date <= end,
        VehicleUnavailablePeriod.end_date >= start,
    ).first()
    if existing_period:
        db.session.rollback()
        return jsonify(error="These dates overlap an existing unavailable period."), 409

    period = VehicleUnavailablePeriod(vehicle_id=vehicle_id, start_date=start, end_date=end)
    db.session.add(period)
    db.session.commit()
    return jsonify(period=period.public()), 201


@api.delete("/vehicles/<int:vehicle_id>/unavailable-periods/<int:period_id>")
@jwt_required()
def delete_unavailable_period(vehicle_id, period_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can manage unavailable dates."), 403
    period = VehicleUnavailablePeriod.query.filter_by(
        id=period_id, vehicle_id=vehicle_id,
    ).first()
    if not period:
        return jsonify(error="Unavailable period not found."), 404
    db.session.delete(period)
    db.session.commit()
    return jsonify(message="Unavailable dates removed.")


@api.get("/owner/bookings")
@jwt_required()
def owner_bookings():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify(error="User not found."), 404
    if user.role != "owner":
        return jsonify(error="Only owner accounts can access booking requests."), 403
    expire_pending_bookings()
    bookings = (
        Booking.query.join(Vehicle)
        .filter(Vehicle.owner_id == user.id)
        .order_by(Booking.created_at.desc())
        .all()
    )
    return jsonify(bookings=[booking.public() for booking in bookings])

@api.patch("/bookings/<int:booking_id>/status")
@jwt_required()
def update_booking_status(booking_id):
    user = db.session.get(User, int(get_jwt_identity()))
    booking = db.session.get(Booking, booking_id)
    if not booking:
        return jsonify(error="Booking not found."), 404
    if not user or booking.vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can update this request."), 403
    if booking.status != "pending":
        return jsonify(error="Only pending requests can be updated."), 409
    status = (request.get_json(silent=True) or {}).get("status")
    if status not in ("confirmed", "cancelled"):
        return jsonify(error="Choose confirmed or cancelled."), 400
    booking.status = status
    db.session.commit()
    return jsonify(booking=booking.public())

@api.post("/vehicles/<int:vehicle_id>/tracker-token")
@jwt_required()
def create_tracker_token(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can configure its GPS tracker."), 403
    token = secrets.token_urlsafe(32)
    device = TrackerDevice.query.filter_by(vehicle_id=vehicle.id).first()
    if not device:
        device = TrackerDevice(vehicle_id=vehicle.id)
        db.session.add(device)
    device.token_hash = generate_password_hash(token)
    device.created_at = datetime.now(UTC).replace(tzinfo=None)
    db.session.commit()
    return jsonify(device_token=token), 201

@api.delete("/vehicles/<int:vehicle_id>/tracker-token")
@jwt_required()
def revoke_tracker_token(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    if not user or vehicle.owner_id != user.id:
        return jsonify(error="Only the vehicle owner can configure its GPS tracker."), 403
    TrackerDevice.query.filter_by(vehicle_id=vehicle.id).delete()
    db.session.commit()
    return jsonify(message="Tracker access revoked.")

@api.post("/tracking/vehicles/<int:vehicle_id>/location")
def report_vehicle_location(vehicle_id):
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle or not vehicle.is_active:
        return jsonify(error="Vehicle is unavailable."), 404
    token = request.headers.get("X-Device-Token", "")
    device = TrackerDevice.query.filter_by(vehicle_id=vehicle.id).first()
    if not token or not device or not check_password_hash(device.token_hash, token):
        return jsonify(error="A valid device token is required."), 401

    data = request.get_json(silent=True) or {}
    latitude, longitude = data.get("latitude"), data.get("longitude")
    if (
        isinstance(latitude, bool) or not isinstance(latitude, (int, float))
        or isinstance(longitude, bool) or not isinstance(longitude, (int, float))
        or not -90 <= latitude <= 90 or not -180 <= longitude <= 180
        or not math.isfinite(float(latitude)) or not math.isfinite(float(longitude))
    ):
        return jsonify(error="Provide valid latitude and longitude coordinates."), 400
    accuracy = data.get("accuracy")
    if accuracy is not None and (
        isinstance(accuracy, bool) or not isinstance(accuracy, (int, float))
        or accuracy < 0 or accuracy > 1_000_000_000
        or not math.isfinite(float(accuracy))
    ):
        return jsonify(error="Accuracy must be a non-negative number."), 400

    location = db.session.get(VehicleLocation, vehicle.id)
    if not location:
        location = VehicleLocation(vehicle_id=vehicle.id)
        db.session.add(location)
    location.latitude = latitude
    location.longitude = longitude
    location.accuracy = accuracy
    location.recorded_at = datetime.now(UTC).replace(tzinfo=None)
    db.session.commit()
    return jsonify(message="Location received.")

@api.get("/vehicles/<int:vehicle_id>/location")
@jwt_required()
def vehicle_location(vehicle_id):
    user = db.session.get(User, int(get_jwt_identity()))
    vehicle = db.session.get(Vehicle, vehicle_id)
    if not vehicle:
        return jsonify(error="Vehicle not found."), 404
    is_owner = user and vehicle.owner_id == user.id
    is_current_customer = user and Booking.query.filter(
        Booking.vehicle_id == vehicle.id,
        Booking.customer_id == user.id,
        Booking.status == "confirmed",
        Booking.start_date <= date.today(),
        Booking.end_date >= date.today(),
    ).first()
    if not is_owner and not is_current_customer:
        return jsonify(error="Live location is available only to the owner and customers with an active confirmed booking."), 403
    location = db.session.get(VehicleLocation, vehicle.id)
    if not location:
        return jsonify(error="No GPS update has been received yet."), 404
    return jsonify(location={
        "latitude": location.latitude,
        "longitude": location.longitude,
        "accuracy": location.accuracy,
        "recorded_at": location.recorded_at.isoformat() + "Z",
    })

@api.post("/bookings")
@jwt_required()
def create_booking():
    data = request.get_json(silent=True) or {}
    try:
        vehicle_id = int(data.get("vehicle_id"))
        start, end = date.fromisoformat(data.get("start_date")), date.fromisoformat(data.get("end_date"))
    except (TypeError, ValueError):
        return jsonify(error="Provide a vehicle and valid start/end dates."), 400
    if end < start or start < date.today():
        return jsonify(error="Choose a valid future date range."), 400
    expire_pending_bookings()
    vehicle = lock_vehicle_schedule(vehicle_id)
    if not vehicle or not vehicle.is_active:
        db.session.rollback()
        return jsonify(error="Vehicle is unavailable."), 404
    if int(get_jwt_identity()) == vehicle.owner_id:
        db.session.rollback()
        return jsonify(error="Owners cannot book their own vehicle."), 403
    unavailable_period = VehicleUnavailablePeriod.query.filter(
        VehicleUnavailablePeriod.vehicle_id == vehicle_id,
        VehicleUnavailablePeriod.start_date <= end,
        VehicleUnavailablePeriod.end_date >= start,
    ).first()
    if unavailable_period:
        db.session.rollback()
        return jsonify(error="Those dates are unavailable. Please choose another range."), 409
    conflict = Booking.query.filter(
        Booking.vehicle_id == vehicle_id,
        Booking.status.in_(["pending", "confirmed"]),
        Booking.start_date <= end,
        Booking.end_date >= start
    ).first()
    if conflict:
        return jsonify(error="Those dates are already requested. Please choose another range."), 409
    days = (end - start).days + 1
    booking = Booking(vehicle_id=vehicle_id, customer_id=int(get_jwt_identity()),
                      start_date=start, end_date=end, total_amount=days * vehicle.price_per_day)
    db.session.add(booking)
    db.session.commit()
    return jsonify(booking=booking.public()), 201

@api.get("/bookings/mine")
@jwt_required()
def my_bookings():
    expire_pending_bookings()
    bookings = Booking.query.filter_by(customer_id=int(get_jwt_identity())).order_by(Booking.created_at.desc()).all()
    return jsonify(bookings=[b.public() for b in bookings])


@api.patch("/bookings/<int:booking_id>/cancel")
@jwt_required()
def cancel_booking(booking_id):
    user = db.session.get(User, int(get_jwt_identity()))
    booking = db.session.get(Booking, booking_id)
    if not booking:
        return jsonify(error="Booking not found."), 404
    if not user or booking.customer_id != user.id:
        return jsonify(error="Only the customer who made this booking can cancel it."), 403
    if booking.status not in ("pending", "confirmed"):
        return jsonify(error="This booking can no longer be cancelled."), 409
    if booking.status == "confirmed" and booking.start_date <= date.today():
        return jsonify(error="A confirmed booking cannot be cancelled on or after its start date."), 409
    booking.status = "cancelled"
    db.session.commit()
    return jsonify(booking=booking.public())
