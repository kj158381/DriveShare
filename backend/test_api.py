import pytest
from run import create_app
from models import db

@pytest.fixture()
def client():
    app = create_app({"TESTING": True, "SQLALCHEMY_DATABASE_URI": "sqlite://",
                      "JWT_SECRET_KEY": "test-jwt-secret-key-that-is-long-enough",
                      "SECRET_KEY": "test-app-secret-key-that-is-long-enough",
                      "FIREBASE_PROJECT_ID": "test-project"})
    with app.app_context():
        db.create_all()
        yield app.test_client()
        db.drop_all()

def test_health(client):
    assert client.get("/health").json["status"] == "ok"

def test_cors_allows_local_vite_origins(monkeypatch):
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    app = create_app({"TESTING": True})
    client = app.test_client()
    for origin in ("http://localhost:5173", "http://127.0.0.1:5173"):
        response = client.options("/api/vehicles", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET",
        })
        assert response.headers["Access-Control-Allow-Origin"] == origin


def test_production_requires_long_distinct_secrets(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SECRET_KEY", "short")
    monkeypatch.setenv("JWT_SECRET_KEY", "also-short")
    with pytest.raises(RuntimeError, match="Production requires distinct"):
        create_app()


def test_firebase_login_reports_unconfigured_project(monkeypatch):
    monkeypatch.delenv("FIREBASE_PROJECT_ID", raising=False)
    app = create_app({"TESTING": True, "FIREBASE_PROJECT_ID": ""})
    response = app.test_client().post("/api/auth/firebase", json={"id_token": "not-a-token"})
    assert response.status_code == 503
    assert "not configured" in response.json["error"]

def test_firebase_login_reports_missing_server_credentials(monkeypatch):
    from google.auth.exceptions import DefaultCredentialsError
    import routes

    app = create_app({"TESTING": True, "FIREBASE_PROJECT_ID": "test-project"})
    monkeypatch.setattr(routes.firebase_admin, "get_app", lambda _project_id: object())

    def verify_without_credentials(*_args, **_kwargs):
        raise DefaultCredentialsError("ADC is missing")

    monkeypatch.setattr(routes.firebase_auth, "verify_id_token", verify_without_credentials)
    response = app.test_client().post("/api/auth/firebase", json={"id_token": "not-a-token"})
    assert response.status_code == 503
    assert response.json["error"] == "Firebase server credentials are not configured."

def test_firebase_login_uses_selected_role_for_new_google_account(client, monkeypatch):
    import routes

    claims = {
        "uid": "google-owner-uid",
        "email": "google-owner@example.com",
        "email_verified": True,
        "name": "Google Owner",
        "firebase": {"sign_in_provider": "google.com"},
    }
    monkeypatch.setattr(routes.firebase_admin, "get_app", lambda _project_id: object())
    monkeypatch.setattr(routes.firebase_auth, "verify_id_token", lambda *_args, **_kwargs: claims)

    response = client.post("/api/auth/firebase", json={
        "id_token": "verified-google-token",
        "role": "owner",
        "owner_profile": {"business_name": "Roadside Cars", "city": "Ponneri"},
    })

    assert response.status_code == 200
    assert response.json["user"]["role"] == "owner"
    assert response.json["user"]["owner_profile"]["business_name"] == "Roadside Cars"
    assert response.json["user"]["owner_profile"]["city"] == "Ponneri"

def test_firebase_login_does_not_downgrade_existing_owner(client, monkeypatch):
    import routes

    registration = client.post("/api/auth/register", json={
        "name": "Existing Owner", "email": "existing-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    claims = {
        "uid": "existing-owner-uid",
        "email": "existing-owner@example.com",
        "email_verified": True,
        "firebase": {"sign_in_provider": "google.com"},
    }
    monkeypatch.setattr(routes.firebase_admin, "get_app", lambda _project_id: object())
    monkeypatch.setattr(routes.firebase_auth, "verify_id_token", lambda *_args, **_kwargs: claims)

    response = client.post("/api/auth/firebase", json={
        "id_token": "verified-google-token", "role": "customer",
    })

    assert registration.status_code == 201
    assert response.status_code == 200
    assert response.json["user"]["role"] == "owner"

def test_register_and_me(client):
    response = client.post("/api/auth/register", json={
        "name": "Test User", "email": "test@example.com", "password": "StrongPass123"
    })
    assert response.status_code == 201
    token = response.json["access_token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json["user"]["email"] == "test@example.com"

def test_customer_can_upgrade_to_owner(client):
    registration = client.post("/api/auth/register", json={
        "name": "New Owner", "email": "upgrade@example.com", "password": "StrongPass123",
    })
    token = registration.json["access_token"]
    response = client.patch("/api/auth/me", headers={
        "Authorization": f"Bearer {token}",
    }, json={
        "role": "owner",
        "owner_profile": {"business_name": "Roadside Cars", "city": "Chennai"},
    })
    assert response.status_code == 200
    assert response.json["user"]["role"] == "owner"
    assert response.json["user"]["owner_profile"]["business_name"] == "Roadside Cars"

def test_owner_listing_tracker_and_booking_access(client):
    owner_response = client.post("/api/auth/register", json={
        "name": "Car Owner", "email": "owner@example.com", "password": "StrongPass123",
        "role": "owner",
        "owner_profile": {
            "business_name": "City Cars", "phone": "555-0100", "city": "Chennai",
            "bio": "Local vehicle owner",
        },
    })
    assert owner_response.status_code == 201
    owner_headers = {"Authorization": f"Bearer {owner_response.json['access_token']}"}

    vehicle_response = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "City Hatchback", "brand": "Example", "model": "One", "year": 2024,
        "city": "Chennai", "price_per_day": 1000,
    })
    assert vehicle_response.status_code == 201
    vehicle = vehicle_response.json["vehicle"]
    assert vehicle["owner"]["business_name"] == "City Cars"
    assert "phone" not in vehicle["owner"]

    token_response = client.post(
        f"/api/vehicles/{vehicle['id']}/tracker-token", headers=owner_headers
    )
    assert token_response.status_code == 201
    device_headers = {"X-Device-Token": token_response.json["device_token"]}
    location_response = client.post(
        f"/api/tracking/vehicles/{vehicle['id']}/location",
        headers=device_headers,
        json={"latitude": 13.0827, "longitude": 80.2707, "accuracy": 8},
    )
    assert location_response.status_code == 200

    customer_response = client.post("/api/auth/register", json={
        "name": "Customer", "email": "customer@example.com", "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer_response.json['access_token']}"}
    location_url = f"/api/vehicles/{vehicle['id']}/location"
    assert client.get(location_url, headers=customer_headers).status_code == 403

    from datetime import UTC, date
    booking_response = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicle["id"],
        "start_date": date.today().isoformat(),
        "end_date": date.today().isoformat(),
    })
    assert booking_response.status_code == 201
    booking_id = booking_response.json["booking"]["id"]
    overlapping_response = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicle["id"],
        "start_date": date.today().isoformat(),
        "end_date": date.today().isoformat(),
    })
    assert overlapping_response.status_code == 409
    status_response = client.patch(
        f"/api/bookings/{booking_id}/status", headers=owner_headers,
        json={"status": "confirmed"},
    )
    assert status_response.status_code == 200
    assert client.get(location_url, headers=customer_headers).json["location"]["latitude"] == 13.0827

    invalid_location = client.post(
        f"/api/tracking/vehicles/{vehicle['id']}/location",
        headers=device_headers,
        json={"latitude": 100, "longitude": 0},
    )
    assert invalid_location.status_code == 400


def test_favorites_are_private_idempotent_and_only_include_active_vehicles(client):
    owner = client.post("/api/auth/register", json={
        "name": "Owner", "email": "favorite-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "Favorite Car", "brand": "Example", "model": "One", "year": 2024,
        "city": "Chennai", "price_per_day": 1000,
    })
    vehicle_id = listing.json["vehicle"]["id"]
    customer = client.post("/api/auth/register", json={
        "name": "Customer", "email": "favorite-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    other_customer = client.post("/api/auth/register", json={
        "name": "Other Customer", "email": "other-favorite@example.com",
        "password": "StrongPass123",
    })
    other_headers = {"Authorization": f"Bearer {other_customer.json['access_token']}"}

    saved = client.post(f"/api/favorites/{vehicle_id}", headers=customer_headers)
    duplicate = client.post(f"/api/favorites/{vehicle_id}", headers=customer_headers)
    assert saved.status_code == 201
    assert duplicate.status_code == 200
    assert len(client.get("/api/favorites", headers=customer_headers).json["vehicles"]) == 1
    assert client.get("/api/favorites", headers=other_headers).json["vehicles"] == []

    client.delete(f"/api/favorites/{vehicle_id}", headers=other_headers)
    assert len(client.get("/api/favorites", headers=customer_headers).json["vehicles"]) == 1
    client.delete(f"/api/favorites/{vehicle_id}", headers=customer_headers)
    assert client.get("/api/favorites", headers=customer_headers).json["vehicles"] == []

    assert client.delete(f"/api/vehicles/{vehicle_id}", headers=owner_headers).status_code == 200
    unavailable = client.post(f"/api/favorites/{vehicle_id}", headers=customer_headers)
    assert unavailable.status_code == 404


def test_owner_can_block_dates_and_renters_cannot_book_them(client):
    from datetime import date, timedelta

    owner = client.post("/api/auth/register", json={
        "name": "Availability Owner", "email": "availability-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "Scheduled Car", "brand": "Example", "model": "Two", "year": 2024,
        "city": "Chennai", "price_per_day": 1500,
    })
    vehicle_id = listing.json["vehicle"]["id"]
    customer = client.post("/api/auth/register", json={
        "name": "Availability Customer", "email": "availability-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    rental_date = (date.today() + timedelta(days=4)).isoformat()

    blocked = client.post(
        f"/api/vehicles/{vehicle_id}/unavailable-periods",
        headers=owner_headers,
        json={"start_date": rental_date, "end_date": rental_date},
    )
    assert blocked.status_code == 201
    assert client.get(
        f"/api/vehicles/{vehicle_id}/availability?start_date={rental_date}&end_date={rental_date}"
    ).json["available"] is False
    booking = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicle_id, "start_date": rental_date, "end_date": rental_date,
    })
    assert booking.status_code == 409

    removed = client.delete(
        f"/api/vehicles/{vehicle_id}/unavailable-periods/{blocked.json['period']['id']}",
        headers=owner_headers,
    )
    assert removed.status_code == 200
    assert client.get(
        f"/api/vehicles/{vehicle_id}/availability?start_date={rental_date}&end_date={rental_date}"
    ).json["available"] is True
    assert client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicle_id, "start_date": rental_date, "end_date": rental_date,
    }).status_code == 201


def test_owner_cannot_block_booking_dates_or_manage_another_owners_calendar(client):
    from datetime import date, timedelta

    owner = client.post("/api/auth/register", json={
        "name": "Schedule Owner", "email": "schedule-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "Booked Car", "brand": "Example", "model": "Three", "year": 2024,
        "city": "Chennai", "price_per_day": 1500,
    })
    vehicle_id = listing.json["vehicle"]["id"]
    customer = client.post("/api/auth/register", json={
        "name": "Schedule Customer", "email": "schedule-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    rental_date = (date.today() + timedelta(days=5)).isoformat()
    booking = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicle_id, "start_date": rental_date, "end_date": rental_date,
    })
    assert booking.status_code == 201

    conflict = client.post(
        f"/api/vehicles/{vehicle_id}/unavailable-periods",
        headers=owner_headers,
        json={"start_date": rental_date, "end_date": rental_date},
    )
    assert conflict.status_code == 409
    other_owner = client.post("/api/auth/register", json={
        "name": "Other Schedule Owner", "email": "other-schedule-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    other_headers = {"Authorization": f"Bearer {other_owner.json['access_token']}"}
    denied = client.get(
        f"/api/vehicles/{vehicle_id}/unavailable-periods", headers=other_headers,
    )
    assert denied.status_code == 403
    invalid = client.post(
        f"/api/vehicles/{vehicle_id}/unavailable-periods",
        headers=owner_headers,
        json={"start_date": rental_date, "end_date": (date.today() + timedelta(days=3)).isoformat()},
    )
    assert invalid.status_code == 400


def test_vehicle_search_filters_specifications_and_date_availability(client):
    from datetime import date, timedelta

    owner = client.post("/api/auth/register", json={
        "name": "Search Owner", "email": "search-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    vehicles = []
    for title, model, price, fuel in (
        ("Available Ride", "E1", 2000, "Electric"),
        ("Blocked Ride", "E2", 2200, "Electric"),
        ("Booked Ride", "E3", 2100, "Electric"),
        ("Price Outlier", "E4", 2800, "Electric"),
        ("Fuel Outlier", "P1", 2100, "Petrol"),
    ):
        response = client.post("/api/vehicles", headers=owner_headers, json={
            "title": title, "brand": "Apex Mobility", "model": model, "year": 2024,
            "city": "Chennai", "price_per_day": price, "seats": 5,
            "transmission": "Automatic", "fuel": fuel,
        })
        assert response.status_code == 201
        vehicles.append(response.json["vehicle"])

    customer = client.post("/api/auth/register", json={
        "name": "Search Customer", "email": "search-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    rental_date = (date.today() + timedelta(days=4)).isoformat()
    assert client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": vehicles[2]["id"], "start_date": rental_date, "end_date": rental_date,
    }).status_code == 201
    blocked = client.post(
        f"/api/vehicles/{vehicles[1]['id']}/unavailable-periods",
        headers=owner_headers,
        json={"start_date": rental_date, "end_date": rental_date},
    )
    assert blocked.status_code == 201

    params = (
        "q=apex&min_price=1900&max_price=2300&seats=5&fuel=electric"
        f"&transmission=automatic&start_date={rental_date}&end_date={rental_date}"
    )
    result = client.get(f"/api/vehicles?{params}")
    assert result.status_code == 200
    assert [vehicle["id"] for vehicle in result.json["vehicles"]] == [vehicles[0]["id"]]

    matching_without_dates = client.get(
        "/api/vehicles?q=apex&min_price=1900&max_price=2300&seats=5&fuel=electric&transmission=automatic"
    )
    assert {vehicle["id"] for vehicle in matching_without_dates.json["vehicles"]} == {
        vehicles[0]["id"], vehicles[1]["id"], vehicles[2]["id"],
    }


def test_vehicle_search_rejects_invalid_filter_ranges(client):
    from datetime import date, timedelta

    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    for query in (
        "?min_price=2000&max_price=1000",
        "?seats=21",
        "?fuel=steam",
        "?transmission=CVT",
        f"?start_date={tomorrow}",
    ):
        response = client.get(f"/api/vehicles{query}")
        assert response.status_code == 400


def test_owner_can_edit_and_unlist_vehicle(client):
    registration = client.post("/api/auth/register", json={
        "name": "Listing Owner", "email": "listing-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    headers = {"Authorization": f"Bearer {registration.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=headers, json={
        "title": "Original", "brand": "Example", "model": "One", "year": 2024,
        "city": "Chennai", "price_per_day": 1000,
    })
    vehicle_id = listing.json["vehicle"]["id"]
    updated = client.put(f"/api/vehicles/{vehicle_id}", headers=headers, json={
        "title": "Updated", "brand": "Example", "model": "Two", "year": 2025,
        "city": "Ponneri", "price_per_day": 1200, "seats": 5,
        "transmission": "Automatic", "fuel": "Petrol", "description": "Updated details",
    })
    assert updated.status_code == 200
    assert updated.json["vehicle"]["title"] == "Updated"
    assert updated.json["vehicle"]["city"] == "Ponneri"
    other_owner = client.post("/api/auth/register", json={
        "name": "Other Owner", "email": "other-listing-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    other_headers = {"Authorization": f"Bearer {other_owner.json['access_token']}"}
    denied = client.put(f"/api/vehicles/{vehicle_id}", headers=other_headers, json={
        "title": "Stolen listing", "brand": "Example", "model": "Two", "year": 2025,
        "city": "Ponneri", "price_per_day": 1200,
    })
    assert denied.status_code == 403
    assert client.delete(f"/api/vehicles/{vehicle_id}", headers=headers).status_code == 200
    assert client.get("/api/vehicles").json["vehicles"] == []
    assert client.get("/api/owner/vehicles", headers=headers).json["vehicles"][0]["is_active"] is False
    assert client.post(f"/api/vehicles/{vehicle_id}/activate", headers=headers).status_code == 200
    assert len(client.get("/api/vehicles").json["vehicles"]) == 1


def test_customer_can_cancel_pending_booking_and_release_dates(client):
    owner = client.post("/api/auth/register", json={
        "name": "Owner", "email": "booking-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "Available", "brand": "Example", "model": "One", "year": 2024,
        "city": "Chennai", "price_per_day": 1000,
    })
    customer = client.post("/api/auth/register", json={
        "name": "Customer", "email": "cancel-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    from datetime import date, timedelta
    rental_date = (date.today() + timedelta(days=2)).isoformat()
    request_body = {
        "vehicle_id": listing.json["vehicle"]["id"],
        "start_date": rental_date,
        "end_date": rental_date,
    }
    booking = client.post("/api/bookings", headers=customer_headers, json=request_body)
    booking_id = booking.json["booking"]["id"]

    cancelled = client.patch(f"/api/bookings/{booking_id}/cancel", headers=customer_headers)
    assert cancelled.status_code == 200
    assert cancelled.json["booking"]["status"] == "cancelled"
    assert client.post("/api/bookings", headers=customer_headers, json=request_body).status_code == 201


def test_expired_pending_bookings_stop_blocking_dates(client):
    from datetime import UTC, date, datetime, timedelta
    from models import Booking

    client.application.config["BOOKING_PENDING_EXPIRY_HOURS"] = 1
    owner = client.post("/api/auth/register", json={
        "name": "Owner", "email": "expiry-owner@example.com",
        "password": "StrongPass123", "role": "owner",
    })
    owner_headers = {"Authorization": f"Bearer {owner.json['access_token']}"}
    listing = client.post("/api/vehicles", headers=owner_headers, json={
        "title": "Available", "brand": "Example", "model": "One", "year": 2024,
        "city": "Chennai", "price_per_day": 1000,
    })
    customer = client.post("/api/auth/register", json={
        "name": "Customer", "email": "expiry-customer@example.com",
        "password": "StrongPass123",
    })
    customer_headers = {"Authorization": f"Bearer {customer.json['access_token']}"}
    rental_date = (date.today() + timedelta(days=2)).isoformat()
    booking = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": listing.json["vehicle"]["id"],
        "start_date": rental_date, "end_date": rental_date,
    })
    stale_booking = db.session.get(Booking, booking.json["booking"]["id"])
    stale_booking.created_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=2)
    db.session.commit()

    mine = client.get("/api/bookings/mine", headers=customer_headers)
    assert mine.json["bookings"][0]["status"] == "expired"
    replacement = client.post("/api/bookings", headers=customer_headers, json={
        "vehicle_id": listing.json["vehicle"]["id"],
        "start_date": rental_date, "end_date": rental_date,
    })
    assert replacement.status_code == 201
