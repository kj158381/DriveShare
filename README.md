# DriveShare

Responsive car-rental marketplace starter (React PWA + Flask API + SQLite or MySQL).

## Included
- React/Vite responsive web app with installable PWA manifest, app icon and an offline-cached app shell (API actions still require a connection)
- Flask REST API
- JWT registration/login and optional Firebase Google sign-in
- Vehicle listing and search by city, listing details, daily price, minimum seats, fuel, transmission, and date availability
- Account-backed saved cars and side-by-side comparison of up to three listings
- Booking creation with date-overlap protection and pre-filled Google Calendar event links for confirmed trips
- Owner-managed unavailable date ranges with renter-side availability checks
- SQLite quick start; optional MySQL via Docker Compose
- Environment-based configuration and basic API tests

## Quick start (Windows PowerShell)

### 1. Database
SQLite is ready by default and requires no separate service. To use MySQL instead, install Docker Desktop and start the included development database:
```powershell
docker compose up -d db
```
Then set `DATABASE_URL=mysql+pymysql://driveshare:driveshare_dev_password@127.0.0.1:3306/driveshare` in `backend/.env`. These Compose credentials are for local development only.

### 2. Backend
```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
flask --app run.py db-init
flask --app run.py seed
flask --app run.py run --debug
```
API: http://127.0.0.1:5000

The backend loads `backend/.env` from its own directory. Keep that file local; it contains app secrets and Firebase Admin credential paths.
After updating an existing database with new models, run `flask --app run.py db-init` once to create missing tables; this command leaves existing records intact.

### 3. Frontend (new terminal)
```powershell
cd frontend
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```
Web app: http://localhost:5173

Vite loads `frontend/.env.local` automatically. Keep your Firebase and Maps settings there; do not overwrite an existing local environment file with the example.

The app has separate pages: `/` (home), `/explore`, `/map`, `/user` (renter dashboard), `/owner` (owner studio), `/trips`, `/calendar` and `/settings`. Google sign-in asks you to choose renter or owner before opening the matching dashboard. Existing accounts keep their saved role; renters can upgrade to owner in Settings.

Maps use Google Maps when a valid, quota-enabled key is configured; otherwise they automatically show an OpenStreetMap map without requiring a Google key or billing account. The fallback is suitable for this low-volume MVP; production traffic should use a map provider whose usage policy and capacity fit the deployment. To enable Google Maps, set `VITE_GOOGLE_MAPS_API_KEY` in the ignored local file `frontend/.env.local`, enable Maps JavaScript API and Geocoding API in the key's project, configure billing/quota, and restrict the key to your site and those APIs. Restart Vite after changing the key. GPS area-name lookup uses Google Geocoding only after the user requests their location; if that service is unavailable, the GPS marker remains visible on the fallback map and the app reports that the area name could not be resolved. The selected map provider receives the coordinates needed to display the requested map; the app does not save browser GPS to the account. Browser map keys are visible to site visitors, so always apply Google Cloud referrer and API restrictions.

## Owner listings and GPS tracking
- Sign up with the **Owner** account type to add a public owner profile, publish and edit vehicle listings, unlist/relist vehicles, and review/confirm booking requests.
- Use **Dates** beside an owner listing to block unavailable ranges. Renters see a live availability check before requesting a booking; the API rechecks dates when requests are submitted, and blocks cannot overlap pending or confirmed bookings.
- On **Explore**, open **Filters** to narrow results by daily budget, minimum seats, fuel, transmission, and pickup/return dates. Date-based results exclude owner-blocked dates and pending or confirmed bookings; if the API is offline, the app does not present preview vehicles as date-available.
- Renters can cancel pending booking requests or future confirmed bookings. Pending requests expire after 24 hours by default (`BOOKING_PENDING_EXPIRY_HOURS`); overlapping pending or confirmed dates are rejected.
- Owners can issue a one-time device token for each vehicle from Owner Studio. Configure a trusted GPS device or provider to `POST` JSON coordinates (`latitude`, `longitude`, optional `accuracy`) to `/api/tracking/vehicles/<vehicle_id>/location` with the `X-Device-Token` header.
- For an MVP phone-based tracker, generate a token and choose **Share this device's live GPS** in Owner Studio. Approve the browser location prompt; updates are sent while the page is open and sharing is on. The live map shows sharing status, the latest fix time and a stop control. Production use requires HTTPS and explicit owner consent.
- The device token is shown only once; generating another token replaces the previous one. Keep it secret and revoke/rotate it if the device is lost.
- Exact coordinates are private: only the vehicle owner and a customer with an active, confirmed booking can view the latest location. Browser location is only requested after the user selects the location button and is not a substitute for a vehicle tracker.
- This starter does not include a GPS hardware/provider integration. Live vehicle tracking requires a compatible tracker/feed configured to send the documented updates.

## Google Calendar scheduling
The **Calendar** page is available from the signed-in navigation for both renters and owners. Confirmed bookings open a pre-filled all-day Google Calendar event; the user signs into Google there and chooses whether to save it. DriveShare does not request Calendar API permissions, read calendar data, or automatically synchronize booking changes. This avoids requiring customers to approve an unverified sensitive OAuth scope. Direct event creation would require completing Google's OAuth app verification and publishing the approved scope.

The renter dashboard has a location map and requests browser GPS only after **Use my location** is pressed. GPS coordinates are reverse-geocoded to a nearby area name instead of being shown as the main location label. If GPS accuracy is poor, the label is shown as approximate. The owner studio shows the owner's session area or the latest available vehicle tracker location. Exact browser GPS is not saved to the account; vehicle tracker coordinates remain access-controlled by the API.

Settings lets a signed-in user update their display name, set a preferred search city on the current device, and review location and calendar privacy behavior.

## Firebase Google sign-in setup
The Firebase Web app settings belong in the frontend environment. For production, add the deployed Render hostname under Firebase Authentication → Settings → Authorized domains, and enable the Google provider. The backend must use the exact same Firebase project ID. On Render, set `FIREBASE_PROJECT_ID` and add the Firebase Admin service-account JSON as the secret environment variable `FIREBASE_SERVICE_ACCOUNT_JSON` (paste the complete JSON value directly into Render; never commit it). Local development can continue using `GOOGLE_APPLICATION_CREDENTIALS` with a service-account file stored outside the repository.

After changing either environment file, restart the affected server. Use `http://localhost:5173` for Google sign-in; Firebase may reject `127.0.0.1` unless that host is separately authorized. Never commit or send the service-account file.

## Demo account
After running the seed command:
- Email: demo@driveshare.local
- Password: DriveShare123!

Change this password and all secrets before any public deployment.

## Production integrations still requiring provider accounts
- Map rendering uses OpenStreetMap as a no-key fallback. Reverse geocoding uses OpenStreetMap's Nominatim service when Google Maps is not configured; configure a restricted Google Maps JavaScript API key only if you want Google's map renderer and geocoder.
- Firebase Google sign-in: set the four frontend Firebase Web SDK variables, set the matching backend `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_JSON`, enable the Google provider, and authorize the deployed website hostname.
- GPS hardware/provider: connect a compatible device/feed to the owner-generated telemetry endpoint.
- Identity verification: configure an appropriate identity provider before describing accounts or vehicles as verified.
- Payments: configure Razorpay keys and server-side webhook verification.
- AI assistant: configure an AI provider key and usage limits.
- Real vehicle GPS: phone-based sharing runs only while the owner has the page open; continuous vehicle tracking requires a compatible tracker/device.
- Email/SMS/OTP: configure a transactional provider.

Never commit `.env` files or API secrets. Do not use demo credentials in production.
Set `APP_ENV=production` in the backend environment before deployment. The API then requires distinct secrets of at least 32 characters and explicit deployed-site `CORS_ORIGINS`; request bodies are capped at 2 MiB by default (`MAX_CONTENT_LENGTH_BYTES`).

## Important scope note
This is a functional MVP foundation, not a claim that every advanced production integration is already active. Payments, live GPS hardware, Firebase Admin credentials, AI, production email, legal workflows, and production security review must be configured and tested before launch.
