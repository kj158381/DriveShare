from datetime import UTC, datetime
from werkzeug.security import generate_password_hash, check_password_hash
from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()

class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    email = db.Column(db.String(180), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), nullable=False, default="customer")
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))

    owner_profile = db.relationship(
        "OwnerProfile", back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    vehicles = db.relationship("Vehicle", back_populates="owner")

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    def public(self):
        result = {"id": self.id, "name": self.name, "email": self.email, "role": self.role}
        if self.owner_profile:
            result["owner_profile"] = self.owner_profile.public(include_phone=True)
        return result


class OwnerProfile(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, unique=True)
    business_name = db.Column(db.String(120), default="")
    phone = db.Column(db.String(40), default="")
    city = db.Column(db.String(100), default="")
    bio = db.Column(db.String(500), default="")

    user = db.relationship("User", back_populates="owner_profile")

    def public(self, include_phone=False):
        result = {
            "name": self.user.name,
            "business_name": self.business_name or "",
            "city": self.city or "",
            "bio": self.bio or "",
        }
        if include_phone:
            result["phone"] = self.phone or ""
        return result

class Vehicle(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    owner_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)
    title = db.Column(db.String(160), nullable=False)
    brand = db.Column(db.String(80), nullable=False)
    model = db.Column(db.String(80), nullable=False)
    year = db.Column(db.Integer, nullable=False)
    city = db.Column(db.String(100), nullable=False, index=True)
    price_per_day = db.Column(db.Integer, nullable=False)
    seats = db.Column(db.Integer, default=5)
    transmission = db.Column(db.String(30), default="Manual")
    fuel = db.Column(db.String(30), default="Petrol")
    image_url = db.Column(db.String(500))
    description = db.Column(db.Text, default="")
    is_active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))

    owner = db.relationship("User", back_populates="vehicles")

    def public(self):
        result = {k: getattr(self, k) for k in [
            "id", "title", "brand", "model", "year", "city", "price_per_day",
            "seats", "transmission", "fuel", "image_url", "description"
        ]}
        result["owner"] = (
            self.owner.owner_profile.public()
            if self.owner and self.owner.owner_profile
            else {"name": self.owner.name if self.owner else "", "city": "", "bio": ""}
        )
        return result


class Favorite(db.Model):
    __table_args__ = (
        db.UniqueConstraint("user_id", "vehicle_id", name="uq_favorite_user_vehicle"),
    )

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, index=True)
    vehicle_id = db.Column(db.Integer, db.ForeignKey("vehicle.id"), nullable=False, index=True)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), nullable=False)

    vehicle = db.relationship("Vehicle")


class VehicleUnavailablePeriod(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    vehicle_id = db.Column(db.Integer, db.ForeignKey("vehicle.id"), nullable=False, index=True)
    start_date = db.Column(db.Date, nullable=False)
    end_date = db.Column(db.Date, nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), nullable=False)

    vehicle = db.relationship("Vehicle")

    def public(self):
        return {
            "id": self.id,
            "vehicle_id": self.vehicle_id,
            "start_date": self.start_date.isoformat(),
            "end_date": self.end_date.isoformat(),
        }


class Booking(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    vehicle_id = db.Column(db.Integer, db.ForeignKey("vehicle.id"), nullable=False)
    customer_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)
    start_date = db.Column(db.Date, nullable=False)
    end_date = db.Column(db.Date, nullable=False)
    total_amount = db.Column(db.Integer, nullable=False)
    status = db.Column(db.String(24), default="pending", nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None))

    vehicle = db.relationship("Vehicle")
    customer = db.relationship("User")

    def public(self):
        return {
            "id": self.id, "vehicle": self.vehicle.public(),
            "start_date": self.start_date.isoformat(), "end_date": self.end_date.isoformat(),
            "total_amount": self.total_amount, "status": self.status,
            "customer": {"id": self.customer.id, "name": self.customer.name}
        }


class TrackerDevice(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    vehicle_id = db.Column(db.Integer, db.ForeignKey("vehicle.id"), nullable=False, unique=True)
    token_hash = db.Column(db.String(255), nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), nullable=False)


class VehicleLocation(db.Model):
    vehicle_id = db.Column(db.Integer, db.ForeignKey("vehicle.id"), primary_key=True)
    latitude = db.Column(db.Float, nullable=False)
    longitude = db.Column(db.Float, nullable=False)
    accuracy = db.Column(db.Float)
    recorded_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), nullable=False)

    vehicle = db.relationship("Vehicle")


class FirebaseIdentity(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    firebase_uid = db.Column(db.String(128), nullable=False, unique=True, index=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, unique=True)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(UTC).replace(tzinfo=None), nullable=False)

    user = db.relationship("User")
