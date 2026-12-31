import os
import secrets
import click
from dotenv import load_dotenv
from flask import Flask, jsonify
from flask_cors import CORS
from flask_jwt_extended import JWTManager
from flask_migrate import Migrate
from models import db, User, Vehicle
from routes import api

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(BACKEND_DIR)

# Load local environment files without overriding existing system variables.
load_dotenv(os.path.join(PROJECT_ROOT, ".env.local"))
load_dotenv(os.path.join(PROJECT_ROOT, ".env"))
load_dotenv(os.path.join(BACKEND_DIR, ".env"))

def create_app(test_config=None):
    app = Flask(__name__)
    environment = os.getenv("APP_ENV", "development").strip().lower()
    secret_key = os.getenv("SECRET_KEY", "")
    jwt_secret_key = os.getenv("JWT_SECRET_KEY", "")
    if environment == "production":
        weak_secret = lambda value: len(value) < 32 or value.lower().startswith("replace-this")
        if weak_secret(secret_key) or weak_secret(jwt_secret_key) or secret_key == jwt_secret_key:
            raise RuntimeError("Production requires distinct SECRET_KEY and JWT_SECRET_KEY values of at least 32 characters.")
    app.config["SECRET_KEY"] = secret_key or secrets.token_hex(32)
    app.config["JWT_SECRET_KEY"] = jwt_secret_key or secrets.token_hex(32)
    database_url = os.getenv("DATABASE_URL", "sqlite:///driveshare.db").strip()
    # Normalize PostgreSQL URLs for the Psycopg 3 driver.
    if database_url.startswith("postgres://"):
        database_url = database_url.replace("postgres://", "postgresql+psycopg://", 1)
    elif database_url.startswith("postgresql://"):
        database_url = database_url.replace("postgresql://", "postgresql+psycopg://", 1)
    app.config["SQLALCHEMY_DATABASE_URI"] = database_url
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    app.config["JWT_ACCESS_TOKEN_EXPIRES"] = 60 * 60 * 8
    app.config["BOOKING_PENDING_EXPIRY_HOURS"] = int(os.getenv("BOOKING_PENDING_EXPIRY_HOURS", "24"))
    app.config["MAX_CONTENT_LENGTH"] = int(os.getenv("MAX_CONTENT_LENGTH_BYTES", str(2 * 1024 * 1024)))
    app.config["FIREBASE_PROJECT_ID"] = os.getenv("FIREBASE_PROJECT_ID", "")
    app.config["FIREBASE_SERVICE_ACCOUNT_JSON"] = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON", "")
    if test_config:
        app.config.update(test_config)

    origins = [
        origin.strip()
        for origin in os.getenv(
            "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
        ).split(",")
        if origin.strip()
    ]
    if environment == "production" and (
        not os.getenv("CORS_ORIGINS")
        or any("localhost" in origin or "127.0.0.1" in origin or origin == "*" for origin in origins)
    ):
        raise RuntimeError("Production requires CORS_ORIGINS to contain only explicit deployed website origins.")
    CORS(app, resources={r"/api/*": {"origins": origins}})
    db.init_app(app)
    Migrate(app, db)
    JWTManager(app)
    app.register_blueprint(api, url_prefix="/api")

    @app.get("/health")
    def health():
        return jsonify(status="ok", service="DriveShare API")

    @app.cli.command("db-init")
    def db_init():
        db.create_all()
        click.echo("Database tables created.")

    @app.cli.command("seed")
    def seed():
        db.create_all()
        if not User.query.filter_by(email="demo@driveshare.local").first():
            user = User(name="DriveShare Demo", email="demo@driveshare.local", role="owner")
            user.set_password("DriveShare123!")
            db.session.add(user)
            db.session.flush()
            samples = [
                Vehicle(owner_id=user.id, title="Hyundai Creta", brand="Hyundai", model="Creta",
                        year=2023, city="Chennai", price_per_day=2200, seats=5,
                        transmission="Automatic", fuel="Petrol",
                        image_url="https://images.unsplash.com/photo-1606152421802-db97b9c7a11b?w=1200"),
                Vehicle(owner_id=user.id, title="Maruti Swift", brand="Maruti Suzuki", model="Swift",
                        year=2022, city="Chennai", price_per_day=1400, seats=5,
                        transmission="Manual", fuel="Petrol",
                        image_url="https://images.unsplash.com/photo-1549317661-bd32c8ce0db2?w=1200"),
                Vehicle(owner_id=user.id, title="Tata Nexon EV", brand="Tata", model="Nexon EV",
                        year=2024, city="Chennai", price_per_day=2600, seats=5,
                        transmission="Automatic", fuel="Electric",
                        image_url="https://images.unsplash.com/photo-1593941707882-a5bba14938c7?w=1200"),
            ]
            db.session.add_all(samples)
            db.session.commit()
        click.echo("Demo data ready.")

    return app

if __name__ == "__main__":
    app = create_app()
    app.run(debug=os.getenv("FLASK_DEBUG", "false").strip().lower() == "true")
