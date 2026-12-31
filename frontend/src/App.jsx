import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDownRight, ArrowRight, BadgeCheck, CalendarDays, CarFront, Check,
  CircleUserRound, Clipboard, Compass, Fuel, Gauge, LocateFixed, LogOut,
  Heart, MapPin, Menu, Navigation, Radio, Scale, Search, ShieldCheck, Signal,
  SlidersHorizontal, Users, X,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { createGoogleSignIn, isFirebaseConfigured } from './firebase.js';
import GoogleMap, { reverseGeocodeArea } from './GoogleMap.jsx';

const API = import.meta.env.VITE_API_URL || 'http://127.0.0.1:5000/api';
const fallbackCars = [
  { id: 'demo1', title: 'Hyundai Creta', brand: 'Hyundai', model: 'Creta', year: 2023, city: 'Chennai', price_per_day: 2200, seats: 5, transmission: 'Automatic', fuel: 'Petrol', image_url: 'https://images.unsplash.com/photo-1606152421802-db97b9c7a11b?w=1200', owner: { name: 'DriveShare Demo', business_name: 'DriveShare Select', city: 'Chennai', bio: 'Curated local rides.' } },
  { id: 'demo2', title: 'Maruti Swift', brand: 'Maruti Suzuki', model: 'Swift', year: 2022, city: 'Chennai', price_per_day: 1400, seats: 5, transmission: 'Manual', fuel: 'Petrol', image_url: 'https://images.unsplash.com/photo-1549317661-bd32c8ce0db2?w=1200', owner: { name: 'DriveShare Demo', business_name: 'DriveShare Select', city: 'Chennai', bio: 'Curated local rides.' } },
  { id: 'demo3', title: 'Tata Nexon EV', brand: 'Tata', model: 'Nexon EV', year: 2024, city: 'Chennai', price_per_day: 2600, seats: 5, transmission: 'Automatic', fuel: 'Electric', image_url: 'https://images.unsplash.com/photo-1593941707882-a5bba14938c7?w=1200', owner: { name: 'DriveShare Demo', business_name: 'DriveShare Select', city: 'Chennai', bio: 'Curated local rides.' } },
];

const emptyVehicle = {
  title: '', brand: '', model: '', year: new Date().getFullYear(), city: '',
  price_per_day: '', seats: 5, transmission: 'Automatic', fuel: 'Petrol',
  image_url: '', description: '',
};

const emptySearchFilters = {
  min_price: '', max_price: '', seats: '', fuel: '', transmission: '',
  start_date: '', end_date: '',
};

function vehicleSearchPath(city, search, filters) {
  const params = new URLSearchParams({ city, q: search });
  for (const key of ['min_price', 'max_price', 'seats', 'fuel', 'transmission']) {
    if (filters[key]) params.set(key, filters[key]);
  }
  if (filters.start_date && filters.end_date) {
    params.set('start_date', filters.start_date);
    params.set('end_date', filters.end_date);
  }
  return `/vehicles?${params.toString()}`;
}

function filterFallbackCars(cars, city, search, filters) {
  if (filters.start_date && filters.end_date) return [];
  const query = search.trim().toLowerCase();
  return cars.filter((car) => {
    const searchable = `${car.title} ${car.brand} ${car.model} ${car.fuel}`.toLowerCase();
    return (!city || car.city.toLowerCase().includes(city.trim().toLowerCase()))
      && (!query || searchable.includes(query))
      && (!filters.min_price || car.price_per_day >= Number(filters.min_price))
      && (!filters.max_price || car.price_per_day <= Number(filters.max_price))
      && (!filters.seats || car.seats >= Number(filters.seats))
      && (!filters.fuel || car.fuel.toLowerCase() === filters.fuel.toLowerCase())
      && (!filters.transmission || car.transmission.toLowerCase() === filters.transmission.toLowerCase());
  });
}

async function api(path, { token, method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function readSavedUser() {
  try {
    return JSON.parse(localStorage.getItem('ds_user') || 'null');
  } catch {
    return null;
  }
}

function isActiveBooking(booking) {
  const today = new Date().toISOString().slice(0, 10);
  return booking.status === 'confirmed' && booking.start_date <= today && booking.end_date >= today;
}

function locationLabel(location) {
  if (location.name === 'Finding nearby area…' || location.name === 'Area name unavailable') {
    return location.name;
  }
  return location.accuracy > 1000 ? `Near ${location.name}` : location.name;
}

function bookingEndDateExclusive(booking) {
  const endExclusive = new Date(`${booking.end_date}T00:00:00Z`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  return endExclusive.toISOString().slice(0, 10);
}

function googleCalendarEvent(booking) {
  return {
    summary: `DriveShare booking: ${booking.vehicle.title}`,
    description: `Confirmed DriveShare booking for ${booking.vehicle.title}.`,
    ...(booking.vehicle.city ? { location: booking.vehicle.city } : {}),
    start: { date: booking.start_date },
    end: { date: bookingEndDateExclusive(booking) },
  };
}

function googleCalendarUrl(booking) {
  const event = googleCalendarEvent(booking);
  const endDate = event.end.date.replace(/-/g, '');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.summary,
    dates: `${booking.start_date.replace(/-/g, '')}/${endDate}`,
    details: event.description,
    location: event.location || '',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const page = location.pathname.replace(/\/+$/, '') || '/';
  const [cars, setCars] = useState(fallbackCars);
  const [city, setCity] = useState(() => localStorage.getItem('ds_preferred_city') || '');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState({ ...emptySearchFilters });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [apiConnected, setApiConnected] = useState(false);
  const [user, setUser] = useState(readSavedUser);
  const [token, setToken] = useState(() => localStorage.getItem('ds_token') || '');
  const [bookings, setBookings] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [favoriteActionId, setFavoriteActionId] = useState(null);
  const [compareVehicles, setCompareVehicles] = useState([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [bookingAvailability, setBookingAvailability] = useState('idle');
  const [bookingAvailabilityMessage, setBookingAvailabilityMessage] = useState('');
  const [availabilityVehicle, setAvailabilityVehicle] = useState(null);
  const [unavailablePeriods, setUnavailablePeriods] = useState([]);
  const [availabilityForm, setAvailabilityForm] = useState({ start_date: '', end_date: '' });
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [ownerVehicles, setOwnerVehicles] = useState([]);
  const [ownerBookings, setOwnerBookings] = useState([]);
  const [selected, setSelected] = useState(null);
  const [modal, setModal] = useState('');
  const [accountRole, setAccountRole] = useState('customer');
  const [pendingGoogleIdToken, setPendingGoogleIdToken] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '' });
  const [ownerForm, setOwnerForm] = useState({ business_name: '', phone: '', city: '', bio: '' });
  const [vehicleForm, setVehicleForm] = useState(emptyVehicle);
  const [editingVehicleId, setEditingVehicleId] = useState(null);
  const [profileForm, setProfileForm] = useState({ business_name: '', phone: '', city: '', bio: '' });
  const [settingsName, setSettingsName] = useState(() => readSavedUser()?.name || '');
  const [settingsCity, setSettingsCity] = useState(() => localStorage.getItem('ds_preferred_city') || '');
  const [dates, setDates] = useState({ start_date: '', end_date: '' });
  const [currentLocation, setCurrentLocation] = useState(null);
  const [locationNameError, setLocationNameError] = useState('');
  const [trackingVehicleId, setTrackingVehicleId] = useState(null);
  const [trackedLocation, setTrackedLocation] = useState(null);
  const [trackingError, setTrackingError] = useState('');
  const [deviceToken, setDeviceToken] = useState('');
  const [deviceVehicleId, setDeviceVehicleId] = useState(null);
  const [gpsSharingVehicleId, setGpsSharingVehicleId] = useState(null);
  const [gpsSharingError, setGpsSharingError] = useState('');
  const [copied, setCopied] = useState(false);
  const gpsWatchId = useRef(null);
  const lastGpsSentAt = useRef(0);
  const gpsRequestInFlight = useRef(false);

  const today = new Date().toISOString().slice(0, 10);
  const searchValidationError = filters.min_price !== '' && filters.max_price !== ''
    && Number(filters.min_price) > Number(filters.max_price)
    ? 'Minimum price cannot exceed maximum price.'
    : '';

  useEffect(() => {
    window.scrollTo(0, 0);
    setMobileMenu(false);
  }, [page]);

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setFavorites([]);
      return undefined;
    }
    api('/favorites', { token }).then((result) => {
      if (!cancelled) setFavorites(result.vehicles);
    }).catch((error) => {
      if (!cancelled) setNotice(error.message);
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (page === '/favorites') {
      setCars(favorites);
      setApiConnected(Boolean(token));
      return undefined;
    }
    if (searchValidationError) {
      setCars([]);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await api(vehicleSearchPath(city, search, filters));
        if (!cancelled) {
          setCars(result.vehicles);
          setApiConnected(true);
        }
      } catch {
        if (!cancelled) {
          setCars(filterFallbackCars(fallbackCars, city, search, filters));
          setApiConnected(false);
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [city, search, filters, page, favorites, token, searchValidationError]);

  useEffect(() => {
    if (!token || !user) return undefined;
    let cancelled = false;
    const loadAccountData = async () => {
      try {
        if (user.role === 'owner') {
          const [vehicleResult, bookingResult] = await Promise.all([
            api('/owner/vehicles', { token }),
            api('/owner/bookings', { token }),
          ]);
          if (!cancelled) {
            setOwnerVehicles(vehicleResult.vehicles);
            setOwnerBookings(bookingResult.bookings);
          }
        } else {
          const result = await api('/bookings/mine', { token });
          if (!cancelled) setBookings(result.bookings);
        }
      } catch (error) {
        if (!cancelled) setNotice(error.message);
      }
    };
    loadAccountData();
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  useEffect(() => {
    if (modal !== 'booking' || !selected || !dates.start_date || !dates.end_date) {
      setBookingAvailability('idle');
      setBookingAvailabilityMessage('');
      return undefined;
    }

    let cancelled = false;
    setBookingAvailability('checking');
    setBookingAvailabilityMessage('');
    const timer = window.setTimeout(async () => {
      try {
        const query = `start_date=${encodeURIComponent(dates.start_date)}&end_date=${encodeURIComponent(dates.end_date)}`;
        const result = await api(`/vehicles/${selected.id}/availability?${query}`);
        if (!cancelled) setBookingAvailability(result.available ? 'available' : 'unavailable');
      } catch (error) {
        if (!cancelled) {
          setBookingAvailability('error');
          setBookingAvailabilityMessage(error.message);
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [modal, selected?.id, dates.start_date, dates.end_date]);

  useEffect(() => {
    setProfileForm(user?.owner_profile || { business_name: '', phone: '', city: '', bio: '' });
    setSettingsName(user?.name || '');
  }, [user]);

  useEffect(() => {
    if (!trackingVehicleId || !token) {
      setTrackedLocation(null);
      setTrackingError('');
      return undefined;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const result = await api(`/vehicles/${trackingVehicleId}/location`, { token });
        if (!cancelled) {
          setTrackedLocation(result.location);
          setTrackingError('');
        }
      } catch (error) {
        if (!cancelled) {
          setTrackedLocation(null);
          setTrackingError(error.message);
        }
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [trackingVehicleId, token]);

  useEffect(() => () => {
    if (gpsWatchId.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchId.current);
    }
  }, []);

  function updateAuthForm(event) {
    setAuthForm({ ...authForm, [event.target.name]: event.target.value });
  }

  function logout() {
    stopGpsSharing();
    localStorage.removeItem('ds_token');
    localStorage.removeItem('ds_user');
    setToken('');
    setUser(null);
    setBookings([]);
    setOwnerVehicles([]);
    setOwnerBookings([]);
    setTrackingVehicleId(null);
    setDeviceToken('');
    setDeviceVehicleId(null);
    setNotice('You have signed out.');
  }

  async function authenticate() {
    setBusy(true);
    setNotice('');
    try {
      const body = modal === 'register'
        ? { ...authForm, role: accountRole, ...(accountRole === 'owner' ? { owner_profile: ownerForm } : {}) }
        : { email: authForm.email, password: authForm.password };
      const result = await api(`/auth/${modal}`, { method: 'POST', body });
      localStorage.setItem('ds_token', result.access_token);
      localStorage.setItem('ds_user', JSON.stringify(result.user));
      setToken(result.access_token);
      setUser(result.user);
      setModal('');
      setAuthForm({ name: '', email: '', password: '' });
      setNotice(`Welcome${result.user.name ? `, ${result.user.name.split(' ')[0]}` : ''}.`);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function authenticateWithGoogle() {
    setBusy(true);
    setNotice('');
    try {
      const { auth, provider } = createGoogleSignIn();
      const credential = await signInWithPopup(auth, provider);
      setPendingGoogleIdToken(await credential.user.getIdToken());
      setAccountRole('customer');
      setOwnerForm({ business_name: '', phone: '', city: '', bio: '' });
      setModal('google-role');
    } catch (error) {
      const messages = {
        'auth/unauthorized-domain': 'This website domain is not authorized in Firebase Authentication. Add the deployed Render hostname to Firebase Authorized domains.',
        'auth/popup-blocked': 'The Google sign-in popup was blocked. Allow popups for this website and try again.',
        'auth/popup-closed-by-user': 'The Google sign-in window was closed before completing authentication.',
        'auth/operation-not-allowed': 'Enable Google as a sign-in provider in Firebase Authentication.',
      };
      setNotice(messages[error.code] || error.message || 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleFavorite(vehicle) {
    if (!token || !user) {
      setNotice('Sign in to save vehicles to your account.');
      setModal('login');
      return;
    }
    if (!Number.isInteger(Number(vehicle.id))) {
      setNotice('Only live vehicle listings can be saved.');
      return;
    }
    const alreadySaved = favorites.some((favorite) => favorite.id === vehicle.id);
    setFavoriteActionId(vehicle.id);
    try {
      if (alreadySaved) {
        await api(`/favorites/${vehicle.id}`, { token, method: 'DELETE' });
        setFavorites((current) => current.filter((favorite) => favorite.id !== vehicle.id));
        setNotice('Vehicle removed from saved cars.');
      } else {
        const result = await api(`/favorites/${vehicle.id}`, { token, method: 'POST' });
        setFavorites((current) => [
          result.vehicle,
          ...current.filter((favorite) => favorite.id !== vehicle.id),
        ]);
        setNotice('Vehicle saved to your account.');
      }
    } catch (error) {
      setNotice(error.message);
    } finally {
      setFavoriteActionId(null);
    }
  }

  function toggleCompare(vehicle) {
    if (compareVehicles.some((item) => item.id === vehicle.id)) {
      const remaining = compareVehicles.filter((item) => item.id !== vehicle.id);
      setCompareVehicles(remaining);
      if (remaining.length < 2) setCompareOpen(false);
    } else if (compareVehicles.length >= 3) {
      setNotice('Compare up to three vehicles at a time.');
    } else {
      setCompareVehicles([...compareVehicles, vehicle]);
    }
  }

  async function completeGoogleSignIn() {
    if (!pendingGoogleIdToken) {
      setNotice('Please start Google sign-in again.');
      setModal('login');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const result = await api('/auth/firebase', {
        method: 'POST',
        body: {
          id_token: pendingGoogleIdToken,
          role: accountRole,
          ...(accountRole === 'owner' ? { owner_profile: ownerForm } : {}),
        },
      });
      localStorage.setItem('ds_token', result.access_token);
      localStorage.setItem('ds_user', JSON.stringify(result.user));
      setToken(result.access_token);
      setUser(result.user);
      setPendingGoogleIdToken('');
      setModal('');
      navigate(result.user.role === 'owner' ? '/owner' : '/user');
      const roleNotice = result.user.role === accountRole
        ? ''
        : ` Your existing ${result.user.role === 'owner' ? 'owner' : 'renter'} account type was kept.`;
      setNotice(`Signed in with Google${result.user.name ? ` as ${result.user.name.split(' ')[0]}` : ''}.${roleNotice}`);
    } catch (error) {
      setNotice(error.message || 'Could not finish Google sign-in.');
    } finally {
      setBusy(false);
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setNotice('Location is not supported by this browser.');
      return;
    }

    setBusy(true);
    setCurrentLocation(null);
    setLocationNameError('');

    let watchId = null;
    let finished = false;
    let bestPosition = null;
    let timeoutId = null;
    let fallbackRequested = false;
    const startedAt = Date.now();
    const maxWaitMs = 60000;
    const goodAccuracyMeters = 150;
    const acceptableAccuracyMeters = 3000;

    const finish = async (position, errorMessage = '') => {
      if (finished) return;
      finished = true;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);

      if (!position) {
        setNotice(errorMessage || 'Your device did not provide a location. Check browser and device location settings, then retry.');
        setBusy(false);
        return;
      }

      const { latitude, longitude, accuracy } = position.coords;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
        || !Number.isFinite(accuracy) || accuracy <= 0
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
        setNotice('Your device returned invalid location data. Please retry.');
        setBusy(false);
        return;
      }

      const gpsPosition = {
        lat: latitude,
        lng: longitude,
        accuracy,
        name: 'Finding nearby area…',
      };
      setCurrentLocation(gpsPosition);

      try {
        const name = await reverseGeocodeArea(latitude, longitude);
        if (!name) throw new Error('No nearby area name was returned.');
        setCurrentLocation((current) => current?.lat === gpsPosition.lat && current?.lng === gpsPosition.lng
          ? { ...current, name }
          : current);
        const quality = accuracy <= goodAccuracyMeters
          ? 'GPS location'
          : accuracy <= acceptableAccuracyMeters
            ? 'Approximate location'
            : 'Low-accuracy network location';
        setNotice(`${quality}: ${name} (accuracy ±${Math.round(accuracy)} m). ${accuracy > acceptableAccuracyMeters ? 'This may be too rough for nearby pickup matching.' : ''}`);
      } catch (error) {
        setLocationNameError(error.message);
        setCurrentLocation((current) => current?.lat === gpsPosition.lat && current?.lng === gpsPosition.lng
          ? { ...current, name: 'Area name unavailable' }
          : current);
        setNotice(`Location received (±${Math.round(accuracy)} m), but the area name could not be looked up: ${error.message}`);
      } finally {
        setBusy(false);
      }
    };

    const requestFallback = () => {
      if (fallbackRequested || finished) return;
      fallbackRequested = true;
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (!bestPosition || position.coords.accuracy < bestPosition.coords.accuracy) {
            bestPosition = position;
          }
          finish(bestPosition);
        },
        () => finish(bestPosition, 'Location permission or device location service prevented the browser from obtaining a position.'),
        { enableHighAccuracy: false, timeout: 15000, maximumAge: 30000 },
      );
    };

    timeoutId = window.setTimeout(() => {
      if (bestPosition) {
        finish(bestPosition);
      } else {
        requestFallback();
      }
    }, maxWaitMs);

    try {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          if (finished) return;
          if (!bestPosition || position.coords.accuracy < bestPosition.coords.accuracy) {
            bestPosition = position;
          }
          if (position.coords.accuracy <= goodAccuracyMeters) {
            finish(position);
          } else if (Date.now() - startedAt >= maxWaitMs) {
            finish(bestPosition);
          }
        },
        () => {
          if (bestPosition) finish(bestPosition);
          else requestFallback();
        },
        { enableHighAccuracy: true, timeout: maxWaitMs, maximumAge: 0 },
      );
    } catch {
      requestFallback();
    }
  }

  async function submitBooking() {
    if (!token) {
      setModal('login');
      return;
    }
    if (bookingAvailability !== 'available') {
      setNotice('Choose dates and confirm availability before sending a request.');
      return;
    }
    setBusy(true);
    try {
      const result = await api('/bookings', {
        token,
        method: 'POST',
        body: { vehicle_id: selected.id, ...dates },
      });
      setNotice(`Request sent to ${selected.owner?.name || 'the owner'}. Estimated total: ₹${result.booking.total_amount.toLocaleString('en-IN')}.`);
      setModal('');
      if (user?.role !== 'owner') {
        const updated = await api('/bookings/mine', { token });
        setBookings(updated.bookings);
      }
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function createListing(event) {
    event.preventDefault();
    setBusy(true);
    try {
      await api(editingVehicleId ? `/vehicles/${editingVehicleId}` : '/vehicles', {
        token,
        method: editingVehicleId ? 'PUT' : 'POST',
        body: {
          ...vehicleForm,
          year: Number(vehicleForm.year),
          price_per_day: Number(vehicleForm.price_per_day),
          seats: Number(vehicleForm.seats),
        },
      });
      const [vehicleResult, carResult] = await Promise.all([
        api('/owner/vehicles', { token }),
        api(vehicleSearchPath(city, search, filters)),
      ]);
      setOwnerVehicles(vehicleResult.vehicles);
      setCars(carResult.vehicles);
      setApiConnected(true);
      setVehicleForm(emptyVehicle);
      setEditingVehicleId(null);
      setNotice(editingVehicleId ? 'Your vehicle listing was updated.' : 'Your vehicle is now listed.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  function editListing(vehicle) {
    setVehicleForm({
      title: vehicle.title,
      brand: vehicle.brand,
      model: vehicle.model,
      year: vehicle.year,
      city: vehicle.city,
      price_per_day: vehicle.price_per_day,
      seats: vehicle.seats,
      transmission: vehicle.transmission,
      fuel: vehicle.fuel,
      image_url: vehicle.image_url || '',
      description: vehicle.description || '',
    });
    setEditingVehicleId(vehicle.id);
    document.getElementById('vehicle-listing-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function setVehicleAvailability(vehicle) {
    if (vehicle.is_active && !window.confirm(`Unlist ${vehicle.title}? Customers will no longer see it.`)) return;
    setBusy(true);
    try {
      await api(
        vehicle.is_active ? `/vehicles/${vehicle.id}` : `/vehicles/${vehicle.id}/activate`,
        { token, method: vehicle.is_active ? 'DELETE' : 'POST' },
      );
      const [vehicleResult, carResult] = await Promise.all([
        api('/owner/vehicles', { token }),
        api(vehicleSearchPath(city, search, filters)),
      ]);
      setOwnerVehicles(vehicleResult.vehicles);
      setCars(carResult.vehicles);
      if (editingVehicleId === vehicle.id) {
        setEditingVehicleId(null);
        setVehicleForm(emptyVehicle);
      }
      setNotice(`${vehicle.title} was ${vehicle.is_active ? 'unlisted' : 'relisted'}.`);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function openAvailabilityManager(vehicle) {
    setAvailabilityVehicle(vehicle);
    setUnavailablePeriods([]);
    setAvailabilityForm({ start_date: '', end_date: '' });
    setAvailabilityBusy(true);
    try {
      const result = await api(`/vehicles/${vehicle.id}/unavailable-periods`, { token });
      setUnavailablePeriods(result.periods);
    } catch (error) {
      setNotice(error.message);
      setAvailabilityVehicle(null);
    } finally {
      setAvailabilityBusy(false);
    }
  }

  async function saveUnavailablePeriod(event) {
    event.preventDefault();
    if (!availabilityVehicle) return;
    setAvailabilityBusy(true);
    try {
      const result = await api(
        `/vehicles/${availabilityVehicle.id}/unavailable-periods`,
        { token, method: 'POST', body: availabilityForm },
      );
      setUnavailablePeriods((current) => [...current, result.period]
        .sort((a, b) => a.start_date.localeCompare(b.start_date)));
      setAvailabilityForm({ start_date: '', end_date: '' });
      setNotice('Those dates are now unavailable for booking.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setAvailabilityBusy(false);
    }
  }

  async function removeUnavailablePeriod(period) {
    if (!availabilityVehicle) return;
    setAvailabilityBusy(true);
    try {
      await api(
        `/vehicles/${availabilityVehicle.id}/unavailable-periods/${period.id}`,
        { token, method: 'DELETE' },
      );
      setUnavailablePeriods((current) => current.filter((item) => item.id !== period.id));
      setNotice('Unavailable dates removed.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setAvailabilityBusy(false);
    }
  }

  async function cancelCustomerBooking(booking) {
    if (!window.confirm(`Cancel the booking for ${booking.vehicle.title}?`)) return;
    setBusy(true);
    try {
      await api(`/bookings/${booking.id}/cancel`, { token, method: 'PATCH' });
      const result = await api('/bookings/mine', { token });
      setBookings(result.bookings);
      setNotice('Booking cancelled.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveOwnerProfile(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api('/auth/me', {
        token,
        method: 'PATCH',
        body: { owner_profile: profileForm },
      });
      setUser(result.user);
      localStorage.setItem('ds_user', JSON.stringify(result.user));
      setNotice('Owner details saved.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const name = settingsName.trim();
    const preferredCity = settingsCity.trim();
    if (!name) {
      setNotice('Your name cannot be blank.');
      return;
    }
    setBusy(true);
    try {
      const result = await api('/auth/me', {
        token,
        method: 'PATCH',
        body: { name },
      });
      setUser(result.user);
      localStorage.setItem('ds_user', JSON.stringify(result.user));
      if (preferredCity) localStorage.setItem('ds_preferred_city', preferredCity);
      else localStorage.removeItem('ds_preferred_city');
      setCity(preferredCity);
      setNotice('Your settings have been saved.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  function closeModal() {
    if (modal === 'google-role') setPendingGoogleIdToken('');
    setModal('');
  }

  async function becomeOwner() {
    setBusy(true);
    try {
      const result = await api('/auth/me', {
        token,
        method: 'PATCH',
        body: { role: 'owner', owner_profile: { city } },
      });
      setUser(result.user);
      localStorage.setItem('ds_user', JSON.stringify(result.user));
      setNotice('Your account is now set up for vehicle owners.');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function changeBookingStatus(bookingId, status) {
    try {
      await api(`/bookings/${bookingId}/status`, { token, method: 'PATCH', body: { status } });
      const result = await api('/owner/bookings', { token });
      setOwnerBookings(result.bookings);
      setNotice(`Booking request ${status}.`);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function issueDeviceToken(vehicle) {
    try {
      if (gpsSharingVehicleId === vehicle.id) stopGpsSharing();
      const result = await api(`/vehicles/${vehicle.id}/tracker-token`, { token, method: 'POST' });
      setDeviceToken(result.device_token);
      setDeviceVehicleId(vehicle.id);
      setSelected(vehicle);
      setNotice('A one-time device token was created. Copy it now; it cannot be viewed again.');
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function revokeDeviceToken(vehicle) {
    try {
      if (gpsSharingVehicleId === vehicle.id) stopGpsSharing();
      await api(`/vehicles/${vehicle.id}/tracker-token`, { token, method: 'DELETE' });
      if (deviceVehicleId === vehicle.id) {
        setDeviceToken('');
        setDeviceVehicleId(null);
      }
      setNotice('Device access revoked. Generate a new token to reconnect.');
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function copyDeviceToken() {
    try {
      await navigator.clipboard.writeText(deviceToken);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setNotice('Clipboard access is unavailable. Select and copy the token manually.');
    }
  }

  function stopGpsSharing() {
    if (gpsWatchId.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchId.current);
      gpsWatchId.current = null;
    }
    gpsRequestInFlight.current = false;
    setGpsSharingVehicleId(null);
    setGpsSharingError('');
  }

  function startGpsSharing(vehicle) {
    if (!navigator.geolocation) {
      setGpsSharingError('Location is not supported by this browser.');
      return;
    }
    if (!deviceToken || deviceVehicleId !== vehicle.id) {
      setGpsSharingError('Generate a device token for this vehicle before sharing GPS.');
      return;
    }
    if (gpsWatchId.current !== null) navigator.geolocation.clearWatch(gpsWatchId.current);
    lastGpsSentAt.current = 0;
    gpsRequestInFlight.current = false;
    setGpsSharingError('');
    setGpsSharingVehicleId(vehicle.id);
    setTrackingVehicleId(vehicle.id);
    navigate('/map');
    gpsWatchId.current = navigator.geolocation.watchPosition(
      async ({ coords }) => {
        const now = Date.now();
        if (gpsRequestInFlight.current || now - lastGpsSentAt.current < 10000) return;
        gpsRequestInFlight.current = true;
        try {
          await api(`/tracking/vehicles/${vehicle.id}/location`, {
            method: 'POST',
            headers: { 'X-Device-Token': deviceToken },
            body: {
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: coords.accuracy,
            },
          });
          lastGpsSentAt.current = now;
          setTrackedLocation({
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy: coords.accuracy,
            recorded_at: new Date(now).toISOString(),
          });
          setTrackingError('');
        } catch (error) {
          stopGpsSharing();
          setGpsSharingError(error.message);
        } finally {
          gpsRequestInFlight.current = false;
        }
      },
      (error) => {
        const messages = {
          1: 'Location permission was not granted.',
          2: 'The device could not determine its location.',
          3: 'GPS lookup timed out. Try again.',
        };
        stopGpsSharing();
        setGpsSharingError(messages[error.code] || 'Could not read the device location.');
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
  }

  function viewLiveLocation(vehicleId) {
    setTrackingVehicleId(vehicleId);
    navigate('/map');
  }

  const trackedVehicle = ownerVehicles.find((vehicle) => vehicle.id === trackingVehicleId)
    || bookings.find((booking) => booking.vehicle.id === trackingVehicleId)?.vehicle;
  const gpsSharingVehicle = ownerVehicles.find((vehicle) => vehicle.id === gpsSharingVehicleId)
    || bookings.find((booking) => booking.vehicle.id === gpsSharingVehicleId)?.vehicle;
  const gpsStatusTitle = gpsSharingError
    ? 'GPS UPDATE FAILED'
    : gpsSharingVehicle
      ? 'PHONE GPS SHARING ACTIVE'
      : trackedLocation
        ? 'LATEST GPS FIX'
        : 'WAITING FOR GPS';
  const deviceEndpoint = selected ? `${API}/tracking/vehicles/${selected.id}/location` : '';
  const calendarBookings = user?.role === 'owner' ? ownerBookings : bookings;

  return (
    <div className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <header className="topbar">
        <Link className="brand" to="/" aria-label="DriveShare home">
          <span className="brand-mark"><CarFront size={19} /></span>
          <span>DRIVE<span className="brand-light">SHARE</span></span>
          <span className="brand-beta">MVP 02</span>
        </Link>
        <nav className={mobileMenu ? 'main-nav nav-open' : 'main-nav'}>
          <NavLink to="/explore" onClick={() => setMobileMenu(false)}>Explore</NavLink>
          <NavLink to="/map" onClick={() => setMobileMenu(false)}>Live map</NavLink>
          {user ? <>
            <NavLink to={user.role === 'owner' ? '/owner' : '/user'} onClick={() => setMobileMenu(false)}>{user.role === 'owner' ? 'Owner studio' : 'My dashboard'}</NavLink>
            <NavLink to="/favorites" onClick={() => setMobileMenu(false)}>Saved cars</NavLink>
            <NavLink to="/calendar" onClick={() => setMobileMenu(false)}>Calendar</NavLink>
            <NavLink to="/settings" onClick={() => setMobileMenu(false)}>Settings</NavLink>
          </> : <NavLink to="/owner" onClick={() => setMobileMenu(false)}>For owners</NavLink>}
        </nav>
        <div className="top-actions">
          <span className={`connection-pill ${apiConnected ? 'is-live' : ''}`}>
            <span />{apiConnected ? 'API CONNECTED' : 'DEMO MODE'}
          </span>
          {user ? (
            <>
              <span className="account-chip"><CircleUserRound size={16} />{user.name.split(' ')[0]}<span className="role-label">{user.role}</span></span>
              <button className="icon-button" onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
            </>
          ) : (
            <>
              <button className="text-button" onClick={() => setModal('login')}>Log in</button>
              <button className="button button-small button-lime" onClick={() => { setModal('register'); setAccountRole('customer'); }}>Create account <ArrowRight size={15} /></button>
            </>
          )}
          <button className="menu-toggle" onClick={() => setMobileMenu(!mobileMenu)} aria-label="Toggle navigation">
            {mobileMenu ? <X size={19} /> : <Menu size={19} />}
          </button>
        </div>
      </header>

      <main id="top">
        {page === '/' && <>
        <section className="hero-grid page-width">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> MOVE WITH INTENTION <span className="eyebrow-index">DS / 001</span></div>
            <h1>Find your next<br /><span>open road.</span></h1>
            <p className="hero-lede">A smarter way to find, book and share cars nearby. Built around real owners, clear details and confident journeys.</p>
            <div className="hero-buttons">
              <Link className="button button-lime" to="/explore">Explore vehicles <ArrowDownRight size={17} /></Link>
              <button className="button button-outline" onClick={locate}><LocateFixed size={16} /> Use my location</button>
            </div>
            <div className="hero-signals">
              <span><ShieldCheck size={15} /> Protected accounts</span>
              <span><Radio size={15} /> GPS-ready</span>
              <span><Compass size={15} /> City discovery</span>
            </div>
            {currentLocation && (
              <div className="location-readout">
                <span className="location-dot" />
                <strong>{locationLabel(currentLocation)}</strong>
                <span>AREA NAME · GPS ACCURACY ±{Math.round(currentLocation.accuracy)} M</span>
                {locationNameError && <span className="location-lookup-error">{locationNameError}</span>}
              </div>
            )}
          </div>
          <div className="hero-visual">
            <GoogleMap city={city} center={trackedLocation ? { lat: trackedLocation.latitude, lng: trackedLocation.longitude } : currentLocation} title={trackedVehicle?.title || 'City search map'} />
            <div className="map-floating-card">
              <div className="map-live-icon"><Activity size={17} /></div>
              <div><strong>{trackedVehicle ? `Tracking ${trackedVehicle.title}` : currentLocation ? locationLabel(currentLocation) : 'Search area'}</strong><span>{trackedLocation ? `Updated ${new Date(trackedLocation.recorded_at).toLocaleTimeString()}` : currentLocation ? 'Your GPS area' : `${city || 'Choose a city'} · search area`}</span></div>
              <span className={trackedLocation ? 'live-tag' : 'map-tag'}><i />{trackedLocation ? 'LIVE' : 'MAP'}</span>
            </div>
            <div className="map-coordinates"><span>GEO / 01</span><span>{currentLocation || trackedLocation ? 'LOCATION FIX ACQUIRED' : 'AWAITING LOCATION PERMISSION'}</span></div>
          </div>
        </section>

        <section className="metrics page-width" aria-label="DriveShare highlights">
          <div className="metric-intro"><span className="metric-kicker">THE DRIVE SHARE STANDARD</span><strong>Better journeys<br />start with clarity.</strong></div>
          <div className="metric"><strong>{apiConnected ? String(cars.length).padStart(2, '0') : '03'}</strong><span>AVAILABLE RIDES</span></div>
          <div className="metric"><strong>01<span className="metric-unit">/CITY</span></strong><span>CITY NETWORK</span></div>
          <div className="metric"><strong>24<span className="metric-unit">/7</span></strong><span>DISCOVERY OPEN</span></div>
          <div className="metric-status"><span className="status-ring"><Signal size={15} /></span><span>NETWORK STATUS<br /><b>{apiConnected ? 'ONLINE' : 'PREVIEW'}</b></span></div>
        </section>
        </>}

        {(page === '/explore' || page === '/favorites') && (
        <section id="explore" className="explore-section page-width">
          <div className="section-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> {page === '/favorites' ? 'RENTER / SAVED CARS' : '01 / DISCOVER'}</div>
              <h2>{page === '/favorites' ? <>Your saved <span>rides.</span></> : <>Cars for the <span>way out there.</span></>}</h2>
              <p>{page === '/favorites' ? 'Keep the vehicles you like together and compare them before booking.' : 'Browse local listings. Compare the details. Choose the ride that fits.'}</p>
            </div>
            {page === '/favorites'
              ? <Link className="button button-outline" to="/explore">Explore cars <ArrowRight size={15} /></Link>
              : <div className="section-aside"><span>LOCAL NETWORK</span><strong>{city || 'Everywhere'}, IN</strong><span className="aside-live"><i /> SEARCH READY</span></div>}
          </div>
          {page === '/explore' && <>
            <div className="search-console">
              <label className="search-field"><MapPin size={17} /><span><small>DESTINATION CITY</small><input value={city} onChange={(event) => setCity(event.target.value)} placeholder="Enter a city" /></span></label>
              <span className="console-divider" />
              <label className="search-field search-wide"><Search size={17} /><span><small>FIND YOUR RIDE</small><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="SUV, electric, city car..." /></span></label>
              <button className="button button-lime search-action" onClick={() => document.getElementById('vehicle-grid')?.scrollIntoView({ behavior: 'smooth' })}>Search <ArrowRight size={16} /></button>
              <button className={`search-filter${filtersOpen ? ' is-active' : ''}`} onClick={() => setFiltersOpen((open) => !open)} aria-expanded={filtersOpen} aria-controls="advanced-search-filters" title="Show search filters"><SlidersHorizontal size={16} /><span>Filters</span>{Object.values(filters).some(Boolean) && <i />}</button>
            </div>
            {filtersOpen && <div id="advanced-search-filters" className="search-advanced-panel">
              <div className="search-filter-grid">
                <label className="search-advanced-field"><span>MINIMUM PRICE / DAY</span><input type="number" min="0" step="1" value={filters.min_price} onChange={(event) => setFilters({ ...filters, min_price: event.target.value })} placeholder="No minimum" /></label>
                <label className="search-advanced-field"><span>MAXIMUM PRICE / DAY</span><input type="number" min="0" step="1" value={filters.max_price} onChange={(event) => setFilters({ ...filters, max_price: event.target.value })} placeholder="No maximum" /></label>
                <label className="search-advanced-field"><span>MINIMUM SEATS</span><select value={filters.seats} onChange={(event) => setFilters({ ...filters, seats: event.target.value })}><option value="">Any</option><option value="2">2+</option><option value="4">4+</option><option value="5">5+</option><option value="7">7+</option></select></label>
                <label className="search-advanced-field"><span>FUEL</span><select value={filters.fuel} onChange={(event) => setFilters({ ...filters, fuel: event.target.value })}><option value="">Any fuel</option><option>Petrol</option><option>Diesel</option><option>Electric</option><option>Hybrid</option></select></label>
                <label className="search-advanced-field"><span>TRANSMISSION</span><select value={filters.transmission} onChange={(event) => setFilters({ ...filters, transmission: event.target.value })}><option value="">Any transmission</option><option>Automatic</option><option>Manual</option></select></label>
                <label className="search-advanced-field"><span>PICKUP DATE</span><input type="date" min={today} value={filters.start_date} onChange={(event) => setFilters({ ...filters, start_date: event.target.value, end_date: filters.end_date && filters.end_date < event.target.value ? '' : filters.end_date })} /></label>
                <label className="search-advanced-field"><span>RETURN DATE</span><input type="date" min={filters.start_date || today} value={filters.end_date} onChange={(event) => setFilters({ ...filters, end_date: event.target.value })} /></label>
              </div>
              <div className="search-filter-footer">
                <span>{filters.start_date && !filters.end_date ? 'Choose a return date to filter available cars.' : 'Filters update the results automatically.'}</span>
                <button type="button" onClick={() => setFilters({ ...emptySearchFilters })} disabled={!Object.values(filters).some(Boolean)}>Clear filters</button>
              </div>
            </div>}
            {searchValidationError && <div className="search-validation-note" role="alert">{searchValidationError}</div>}
            {!apiConnected && <div className="preview-note"><span className="pulse-dot" />{filters.start_date && filters.end_date ? 'Live availability cannot be confirmed while the API is offline; preview cars are hidden for date searches.' : 'Preview listings are shown while the API is offline. Start the backend for live inventory and bookings.'}</div>}
          </>}
          <div id="vehicle-grid" className="vehicle-grid">
            {cars.map((car, index) => (
              <article className="vehicle-card" key={car.id}>
                <div className="vehicle-image">
                  <img src={car.image_url || 'https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?w=1200'} alt={car.title} loading="lazy" />
                  <span className="vehicle-number">0{index + 1} / RIDE</span>
                  <span className="fuel-chip"><span />{car.fuel}</span>
                  <span className="image-shade" />
                  <button className="image-arrow" onClick={() => { setSelected(car); setDates({ start_date: '', end_date: '' }); setModal('booking'); }} aria-label={`Book ${car.title}`}><ArrowDownRight size={18} /></button>
                </div>
                <div className="vehicle-info">
                  <div className="vehicle-title-row"><div><span className="vehicle-make">{car.brand} / {car.year}</span><h3>{car.title}</h3></div><div className="vehicle-price"><strong>₹{Number(car.price_per_day).toLocaleString('en-IN')}</strong><span>PER DAY</span></div></div>
                  <div className="vehicle-specs"><span><Users size={14} />{car.seats} seats</span><span><Gauge size={14} />{car.transmission}</span><span><Fuel size={14} />{car.fuel}</span></div>
                  <div className="owner-strip"><span className="owner-avatar">{(car.owner?.name || 'O').slice(0, 1).toUpperCase()}</span><span><small>LISTED BY</small><strong>{car.owner?.business_name || car.owner?.name || 'Local owner'}</strong></span><span className="owner-city"><MapPin size={12} />{car.city}</span></div>
                  {car.owner?.bio && <p className="owner-bio">{car.owner.bio}</p>}
                  <div className="vehicle-card-actions">
                    <button className={`vehicle-card-action${favorites.some((favorite) => favorite.id === car.id) ? ' is-saved' : ''}`} onClick={() => toggleFavorite(car)} disabled={favoriteActionId === car.id} aria-pressed={favorites.some((favorite) => favorite.id === car.id)}>
                      <Heart size={14} fill={favorites.some((favorite) => favorite.id === car.id) ? 'currentColor' : 'none'} />{favorites.some((favorite) => favorite.id === car.id) ? 'Saved' : 'Save'}
                    </button>
                    <button className={`vehicle-card-action${compareVehicles.some((item) => item.id === car.id) ? ' is-comparing' : ''}`} onClick={() => toggleCompare(car)} aria-pressed={compareVehicles.some((item) => item.id === car.id)}>
                      <Scale size={14} />{compareVehicles.some((item) => item.id === car.id) ? 'Selected' : 'Compare'}
                    </button>
                  </div>
                  <button className="card-book" onClick={() => { setSelected(car); setDates({ start_date: '', end_date: '' }); setModal('booking'); }}>View vehicle <ArrowRight size={16} /></button>
                </div>
              </article>
            ))}
            {cars.length === 0 && <div className="empty-state"><CarFront size={30} /><strong>{page === '/favorites' ? (user ? 'No saved rides yet.' : 'Sign in to save rides.') : 'No rides found in this search.'}</strong><span>{page === '/favorites' ? 'Save a vehicle while exploring and it will appear here.' : 'Try another city or clear your search.'}</span>{page === '/favorites' && !user ? <button className="button button-outline" onClick={() => setModal('login')}>Sign in <ArrowRight size={15} /></button> : page === '/favorites' ? <Link className="button button-outline" to="/explore">Explore cars <ArrowRight size={15} /></Link> : <button className="button button-outline" onClick={() => { setSearch(''); setCity(''); setFilters({ ...emptySearchFilters }); }}>Clear search</button>}</div>}
          </div>
          <div className="exact-location-note"><ShieldCheck size={15} /> Vehicle coordinates stay private and are shared only with an owner or a customer with an active, confirmed booking.</div>
        </section>
        )}

        {page === '/map' && (
        <section id="live-map" className="map-feature page-width">
          <div className="map-feature-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> 02 / LIVE LOCATION</div>
            <h2>Connected when<br /><span>it matters.</span></h2>
            <p>Find a city before you book. When a confirmed trip is active, authorized owners and renters can see the latest GPS position from the vehicle's connected tracker.</p>
            <div className="feature-points">
              <div><span><LocateFixed size={16} /></span><div><strong>Location with consent</strong><small>Your device location is requested only when you choose it.</small></div></div>
              <div><span><Radio size={16} /></span><div><strong>Owner-connected GPS</strong><small>Vehicle tracking activates only after a compatible feed is connected.</small></div></div>
              <div><span><ShieldCheck size={16} /></span><div><strong>Private by design</strong><small>Exact vehicle coordinates are never shown on public listings.</small></div></div>
            </div>
            {!import.meta.env.VITE_GOOGLE_MAPS_API_KEY && <div className="map-key-hint">Google Maps is optional; OpenStreetMap works without a key.</div>}
          </div>
          <div className="map-feature-panel">
            <GoogleMap city={city} center={trackedLocation ? { lat: trackedLocation.latitude, lng: trackedLocation.longitude } : currentLocation} title="DriveShare live location" />
            <div className="map-panel-footer"><div><span className="footer-label">MAP PROVIDER</span><strong>Google Maps · OSM fallback</strong></div><div><span className="footer-label">CURRENT VIEW</span><strong>{trackedVehicle?.title || city || 'City overview'}</strong></div><button onClick={locate}><LocateFixed size={15} /> Locate me</button></div>
            {(gpsSharingVehicle || trackedVehicle || gpsSharingError) && <div className={`map-gps-status${gpsSharingError ? ' map-gps-error' : ''}`} role="status" aria-live="polite">
              <span className="map-gps-indicator"><Radio size={16} /></span>
              <div className="map-gps-details">
                <strong>{gpsStatusTitle}{(gpsSharingVehicle || trackedVehicle) ? ` · ${(gpsSharingVehicle || trackedVehicle).title}` : ''}</strong>
                <span>{gpsSharingError || (trackedLocation ? `Last fix ${new Date(trackedLocation.recorded_at).toLocaleTimeString()}` : trackingError || 'Waiting for the first GPS fix…')}</span>
              </div>
              {gpsSharingVehicle && <button className="button button-outline" onClick={stopGpsSharing}>Stop sharing</button>}
            </div>}
          </div>
        </section>
        )}

        {page === '/user' && user?.role === 'customer' && (
          <section className="workspace-section user-dashboard page-width">
            <div className="section-heading">
              <div><div className="eyebrow"><span className="eyebrow-line" /> RENTER / DASHBOARD</div><h2>Welcome back, <span>{user.name.split(' ')[0]}.</span></h2><p>Your trips, location and booking calendar in one place.</p></div>
              <Link className="button button-outline" to="/explore">Find a ride <ArrowRight size={15} /></Link>
            </div>
            <div className="dashboard-shortcuts">
              <Link className="button button-outline" to="/trips"><CalendarDays size={15} />My trips</Link>
              <Link className="button button-outline" to="/favorites"><Heart size={15} />Saved cars ({favorites.length})</Link>
              <Link className="button button-outline" to="/calendar"><CalendarDays size={15} />Booking calendar</Link>
              <Link className="button button-outline" to="/settings"><SlidersHorizontal size={15} />Settings</Link>
            </div>
            <div className="workspace-grid">
              <div className="studio-panel dashboard-map-panel">
                <div className="panel-heading"><div><span className="panel-index">A / LOCATION</span><h3>Your location</h3></div><MapPin size={19} /></div>
                <GoogleMap city={city} center={trackedLocation ? { lat: trackedLocation.latitude, lng: trackedLocation.longitude } : currentLocation} title="Your current location" />
                <div className="dashboard-location-footer">
                  <span>{currentLocation ? `${locationLabel(currentLocation)} · GPS fix ±${Math.round(currentLocation.accuracy)} m` : `${city || 'No preferred city'} · precise location not shared`}</span>
                  <button className="button button-outline" onClick={locate} disabled={busy}><LocateFixed size={15} />Use my location</button>
                </div>
                {locationNameError && <span className="location-lookup-error">{locationNameError}</span>}
              </div>
              <div className="dashboard-side-panels">
                <div className="studio-panel">
                  <div className="panel-heading"><div><span className="panel-index">B / BOOKINGS</span><h3>Your reservations</h3></div><CalendarDays size={19} /></div>
                  <div className="dashboard-counts"><span><strong>{bookings.length}</strong>Total trips</span><span><strong>{bookings.filter((booking) => booking.status === 'confirmed').length}</strong>Confirmed</span></div>
                  <p className="panel-copy">Review request status, add confirmed rides to your calendar, or track an active trip.</p>
                  <div className="dashboard-shortcuts">
                    <Link className="button button-outline" to="/trips">Open my trips <ArrowRight size={15} /></Link>
                    <Link className="button button-lime" to="/calendar">Open calendar <CalendarDays size={15} /></Link>
                  </div>
                </div>
                <div className="studio-panel">
                  <div className="panel-heading"><div><span className="panel-index">C / PRIVACY</span><h3>Location controls</h3></div><ShieldCheck size={19} /></div>
                  <p className="panel-copy">Your precise browser location is requested only when you press the location button. It is not saved to your account.</p>
                  <Link className="text-link" to="/settings">Manage account and location settings <ArrowRight size={14} /></Link>
                </div>
              </div>
            </div>
          </section>
        )}

        {page === '/user' && !user && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> RENTER / DASHBOARD</div><h2>Your rides,<br /><span>in one place.</span></h2><p>Sign in to see your trips, calendar and location tools.</p><button className="button button-lime" onClick={() => setModal('login')}>Log in <ArrowRight size={15} /></button></div>
            <div className="callout-art"><CalendarDays size={80} strokeWidth={0.8} /><span className="callout-coord">RENTER DASHBOARD</span></div>
          </section>
        )}

        {page === '/user' && user?.role === 'owner' && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> OWNER / DASHBOARD</div><h2>Your owner tools<br /><span>are ready.</span></h2><p>This account is set up as an owner. Open your studio to manage vehicles and booking requests.</p><Link className="button button-lime" to="/owner">Open owner studio <ArrowRight size={15} /></Link></div>
            <div className="callout-art"><CarFront size={80} strokeWidth={0.8} /><span className="callout-coord">OWNER STUDIO</span></div>
          </section>
        )}

        {page === '/calendar' && (
          <section className="workspace-section calendar-page page-width">
            <div className="section-heading">
              <div><div className="eyebrow"><span className="eyebrow-line" /> SCHEDULING / GOOGLE CALENDAR</div><h2>Keep every trip <span>on schedule.</span></h2><p>Confirmed bookings can be added to your personal Google Calendar.</p></div>
              <div className="calendar-page-actions">
                <a className="button button-outline" href="https://calendar.google.com/calendar/u/0/r" target="_blank" rel="noopener noreferrer">Open Google Calendar <ArrowRight size={15} /></a>
              </div>
            </div>
            {!user ? (
              <div className="panel-empty trips-empty"><CalendarDays size={24} /><strong>Sign in to see your bookings.</strong><span>Confirmed trips will appear here with an add-to-calendar action.</span><button className="button button-lime" onClick={() => setModal('login')}>Log in <ArrowRight size={15} /></button></div>
            ) : calendarBookings.length ? (
              <div className="calendar-booking-list">{calendarBookings.map((booking) => (
                <article className="studio-panel calendar-booking" key={booking.id}>
                  <div className="calendar-booking-main"><span className={`booking-status status-${booking.status}`}>{booking.status}</span><h3>{booking.vehicle.title}</h3><span className="trip-city"><MapPin size={14} />{booking.vehicle.city}</span></div>
                  <div className="calendar-booking-dates"><span><small>START</small>{booking.start_date}</span><span><small>END</small>{booking.end_date}</span></div>
                  {booking.status === 'confirmed'
                    ? <a className="button button-lime calendar-booking-action" href={googleCalendarUrl(booking)} target="_blank" rel="noopener noreferrer"><CalendarDays size={15} />Add to Google Calendar</a>
                    : <span className="calendar-pending">{booking.status === 'pending' ? 'Calendar event available after confirmation' : 'Only confirmed bookings can be added'}</span>}
                </article>
              ))}</div>
            ) : (
              <div className="panel-empty trips-empty"><CalendarDays size={24} /><strong>No bookings to schedule yet.</strong><span>After a booking is confirmed, it will appear here with a Google Calendar action.</span><Link className="button button-outline" to={user.role === 'owner' ? '/owner' : '/explore'}>{user.role === 'owner' ? 'Open owner studio' : 'Explore cars'} <ArrowRight size={15} /></Link></div>
            )}
            <p className="calendar-disclaimer">This opens a pre-filled event in Google Calendar. Sign in there and choose Save; DriveShare does not request Calendar access, read your calendar, or sync later booking changes.</p>
          </section>
        )}

        {page === '/settings' && user && (
          <section className="workspace-section settings-page page-width">
            <div className="section-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> ACCOUNT / PREFERENCES</div><h2>Your settings, <span>your choice.</span></h2><p>Manage your profile, preferred search city and location privacy.</p></div></div>
            <div className="workspace-grid settings-grid">
              <form className="studio-panel studio-form settings-form" onSubmit={saveSettings}>
                <div className="panel-heading"><div><span className="panel-index">A / ACCOUNT</span><h3>Profile details</h3></div><CircleUserRound size={19} /></div>
                <label>Display name<input required maxLength={120} value={settingsName} onChange={(event) => setSettingsName(event.target.value)} /></label>
                <label>Email address<input value={user.email} readOnly /></label>
                <label>Account type<input value={user.role === 'owner' ? 'Owner' : 'Renter'} readOnly /></label>
                <label>Preferred search city<input maxLength={100} value={settingsCity} onChange={(event) => setSettingsCity(event.target.value)} placeholder="e.g. Ponneri" /></label>
                <span className="settings-note">The preferred city stays on this device and helps focus vehicle discovery. It is not GPS.</span>
                <button className="button button-lime" type="submit" disabled={busy}>Save settings <Check size={15} /></button>
                {user.role === 'customer' && <button className="text-link settings-upgrade" type="button" disabled={busy} onClick={becomeOwner}>Become an owner <ArrowRight size={14} /></button>}
              </form>
              <div className="dashboard-side-panels">
                <div className="studio-panel">
                  <div className="panel-heading"><div><span className="panel-index">B / LOCATION PRIVACY</span><h3>Use current location</h3></div><LocateFixed size={19} /></div>
                  <p className="panel-copy">Location permission is requested only after you press the button. The map provider receives your GPS fix to show the map; Google may also resolve its area name when available. The location is not saved to your account.</p>
                  <button className="button button-outline" onClick={locate} disabled={busy}><LocateFixed size={15} />Share location for this session</button>
                  {currentLocation && <div className="settings-location-readout"><strong>{locationLabel(currentLocation)}</strong><span>GPS accuracy ±{Math.round(currentLocation.accuracy)} m · session only</span>{locationNameError && <span className="location-lookup-error">{locationNameError}</span>}</div>}
                </div>
                <div className="studio-panel">
                  <div className="panel-heading"><div><span className="panel-index">C / CALENDAR</span><h3>Google Calendar</h3></div><CalendarDays size={19} /></div>
                  <p className="panel-copy">Add a confirmed booking using a pre-filled Google Calendar event. No extra Calendar permission is requested.</p>
                  <div className="dashboard-shortcuts"><Link className="button button-outline" to="/calendar">Manage booking events <ArrowRight size={15} /></Link><a className="text-link" href="https://calendar.google.com/calendar/u/0/r" target="_blank" rel="noopener noreferrer">Open Google Calendar</a></div>
                </div>
              </div>
            </div>
          </section>
        )}

        {page === '/settings' && !user && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> ACCOUNT / PREFERENCES</div><h2>Sign in to manage<br /><span>your settings.</span></h2><p>Your account and location preferences are available after you sign in.</p><button className="button button-lime" onClick={() => setModal('login')}>Log in <ArrowRight size={15} /></button></div>
            <div className="callout-art"><SlidersHorizontal size={80} strokeWidth={0.8} /><span className="callout-coord">ACCOUNT SETTINGS</span></div>
          </section>
        )}

        {page === '/owner' && user?.role === 'owner' && (
          <section id="owner-studio" className="owner-studio page-width">
            <div className="section-heading owner-heading">
              <div><div className="eyebrow"><span className="eyebrow-line" /> 03 / OWNER STUDIO</div><h2>Make room for <span>the road.</span></h2><p>Manage your profile, listings, booking requests and connected trackers.</p></div>
              <div className="owner-account-status"><BadgeCheck size={16} /><span>OWNER ACCOUNT<br /><strong>{user.name}</strong></span></div>
            </div>
            <div className="studio-panel owner-map-panel">
              <div className="panel-heading"><div><span className="panel-index">A / LOCATION</span><h3>Owner and fleet location</h3></div><MapPin size={19} /></div>
              <GoogleMap city={profileForm.city || city} center={trackedLocation ? { lat: trackedLocation.latitude, lng: trackedLocation.longitude } : currentLocation} title={trackedVehicle?.title || 'Owner location'} />
              <div className="dashboard-location-footer"><span>{trackedLocation ? `${trackedVehicle?.title || 'Vehicle'} GPS updated ${new Date(trackedLocation.recorded_at).toLocaleTimeString()}` : currentLocation ? `${locationLabel(currentLocation)} · session location` : 'Vehicle GPS appears after a connected tracker sends a location fix'}</span><button className="button button-outline" onClick={locate} disabled={busy}><LocateFixed size={15} />Use my location</button></div>
            </div>
            <div className="studio-grid">
              <div className="studio-panel profile-panel">
                <div className="panel-heading"><div><span className="panel-index">A / PROFILE</span><h3>Owner details</h3></div><CircleUserRound size={19} /></div>
                <form onSubmit={saveOwnerProfile} className="studio-form">
                  <label>Business name<input value={profileForm.business_name || ''} onChange={(event) => setProfileForm({ ...profileForm, business_name: event.target.value })} placeholder="Your brand or name" maxLength={120} /></label>
                  <label>Public city<input value={profileForm.city || ''} onChange={(event) => setProfileForm({ ...profileForm, city: event.target.value })} placeholder="Chennai" maxLength={100} /></label>
                  <label>Contact phone <span className="private-tag">PRIVATE</span><input value={profileForm.phone || ''} onChange={(event) => setProfileForm({ ...profileForm, phone: event.target.value })} placeholder="Optional; visible only to you" maxLength={40} /></label>
                  <label>About you<textarea value={profileForm.bio || ''} onChange={(event) => setProfileForm({ ...profileForm, bio: event.target.value })} placeholder="Tell renters what to expect..." maxLength={500} rows={3} /></label>
                  <button className="button button-lime" type="submit" disabled={busy}>Save profile <Check size={15} /></button>
                </form>
              </div>
              <div className="studio-panel listing-panel">
                <div className="panel-heading"><div><span className="panel-index">B / INVENTORY</span><h3>List a vehicle</h3></div><CarFront size={19} /></div>
                <form id="vehicle-listing-form" className="studio-form vehicle-form" onSubmit={createListing}>
                  <div className="form-pair"><label>Listing title<input required value={vehicleForm.title} onChange={(event) => setVehicleForm({ ...vehicleForm, title: event.target.value })} placeholder="e.g. City-ready SUV" /></label><label>Brand<input required value={vehicleForm.brand} onChange={(event) => setVehicleForm({ ...vehicleForm, brand: event.target.value })} placeholder="Toyota" /></label></div>
                  <div className="form-pair"><label>Model<input required value={vehicleForm.model} onChange={(event) => setVehicleForm({ ...vehicleForm, model: event.target.value })} placeholder="Innova" /></label><label>Year<input required type="number" min="1950" max="2100" value={vehicleForm.year} onChange={(event) => setVehicleForm({ ...vehicleForm, year: event.target.value })} /></label></div>
                  <div className="form-pair"><label>City<input required value={vehicleForm.city} onChange={(event) => setVehicleForm({ ...vehicleForm, city: event.target.value })} placeholder="Chennai" /></label><label>Price / day (₹)<input required type="number" min="1" value={vehicleForm.price_per_day} onChange={(event) => setVehicleForm({ ...vehicleForm, price_per_day: event.target.value })} placeholder="1800" /></label></div>
                  <div className="form-pair"><label>Fuel<select value={vehicleForm.fuel} onChange={(event) => setVehicleForm({ ...vehicleForm, fuel: event.target.value })}><option>Petrol</option><option>Diesel</option><option>Electric</option><option>Hybrid</option></select></label><label>Transmission<select value={vehicleForm.transmission} onChange={(event) => setVehicleForm({ ...vehicleForm, transmission: event.target.value })}><option>Automatic</option><option>Manual</option></select></label></div>
                  <label>Seats<input required type="number" min="1" max="20" value={vehicleForm.seats} onChange={(event) => setVehicleForm({ ...vehicleForm, seats: event.target.value })} /></label>
                  <label>Image URL<input type="url" value={vehicleForm.image_url} onChange={(event) => setVehicleForm({ ...vehicleForm, image_url: event.target.value })} placeholder="https://..." /></label>
                  <label>Listing details<textarea value={vehicleForm.description} onChange={(event) => setVehicleForm({ ...vehicleForm, description: event.target.value })} placeholder="Share the details renters should know..." rows={2} /></label>
                  <div className="listing-form-actions">
                    <button className="button button-lime" type="submit" disabled={busy}>{editingVehicleId ? 'Save listing changes' : 'Publish listing'} <ArrowRight size={15} /></button>
                    {editingVehicleId && <button className="button button-outline" type="button" disabled={busy} onClick={() => { setEditingVehicleId(null); setVehicleForm(emptyVehicle); }}>Cancel edit</button>}
                  </div>
                </form>
                <div className="owner-listing-management">
                  <span className="panel-index">YOUR LISTINGS · {ownerVehicles.length}</span>
                  {ownerVehicles.length ? ownerVehicles.map((vehicle) => (
                    <div className="tracker-row" key={vehicle.id}>
                      <div><strong>{vehicle.title}</strong><span>{vehicle.city} · ₹{vehicle.price_per_day.toLocaleString('en-IN')} / day</span></div>
                      <div className="tracker-actions">
                        <button className="mini-action" onClick={() => editListing(vehicle)} disabled={busy} aria-label={`Edit ${vehicle.title}`}>Edit</button>
                        <button className="mini-action" onClick={() => openAvailabilityManager(vehicle)} disabled={availabilityBusy} aria-label={`Manage dates for ${vehicle.title}`}>Dates</button>
                        <button className={`mini-action ${vehicle.is_active ? 'mini-danger' : ''}`} onClick={() => setVehicleAvailability(vehicle)} disabled={busy} aria-label={`${vehicle.is_active ? 'Unlist' : 'Relist'} ${vehicle.title}`}>{vehicle.is_active ? 'Unlist' : 'Relist'}</button>
                      </div>
                    </div>
                  )) : <span className="tracker-empty">Your published vehicles will appear here.</span>}
                </div>
              </div>
              <div id="my-trips" className="studio-panel requests-panel">
                <div className="panel-heading"><div><span className="panel-index">C / OPERATIONS</span><h3>Booking requests</h3></div><CalendarDays size={19} /></div>
                {ownerBookings.length ? <div className="request-list">{ownerBookings.map((booking) => (
                  <div className="request-row" key={booking.id}>
                    <div className="request-avatar">{booking.customer.name.slice(0, 1).toUpperCase()}</div>
                    <div className="request-details"><strong>{booking.customer.name}</strong><span>{booking.vehicle.title} · {booking.start_date} — {booking.end_date}</span><span className={`booking-status status-${booking.status}`}>{booking.status}</span></div>
                    <div className="request-actions">
                      {booking.status === 'pending' ? <>
                        <button className="approve-button" onClick={() => changeBookingStatus(booking.id, 'confirmed')} aria-label="Confirm booking"><Check size={15} /></button>
                        <button className="reject-button" onClick={() => changeBookingStatus(booking.id, 'cancelled')} aria-label="Decline booking"><X size={15} /></button>
                      </> : <>
                        <span className="request-total">₹{booking.total_amount.toLocaleString('en-IN')}</span>
                        {booking.status === 'confirmed' && <a className="calendar-action" href={googleCalendarUrl(booking)} target="_blank" rel="noopener noreferrer" aria-label={`Add ${booking.vehicle.title} booking to Google Calendar`} title="Add to Google Calendar"><CalendarDays size={15} /></a>}
                      </>}
                    </div>
                  </div>
                ))}</div> : <div className="panel-empty"><CalendarDays size={24} /><strong>No booking requests yet.</strong><span>New requests will appear here.</span></div>}
              </div>
              <div className="studio-panel tracker-panel">
                <div className="panel-heading"><div><span className="panel-index">D / TELEMETRY</span><h3>Connect a GPS device</h3></div><Signal size={19} /></div>
                <p className="panel-copy">Issue a private token for a vehicle tracker. Store it on your device and send coordinate updates to the endpoint below.</p>
                {ownerVehicles.length ? <div className="tracker-list">{ownerVehicles.map((vehicle) => (
                  <div className="tracker-row" key={vehicle.id}>
                    <div><strong>{vehicle.title}</strong><span>{vehicle.city} · {vehicle.fuel}</span></div>
                    <div className="tracker-actions">
                      <button className="mini-action" onClick={() => viewLiveLocation(vehicle.id)} title="View latest location"><Navigation size={15} /></button>
                      <button className={`mini-action ${gpsSharingVehicleId === vehicle.id ? 'gps-sharing-active' : ''}`} onClick={() => gpsSharingVehicleId === vehicle.id ? stopGpsSharing() : startGpsSharing(vehicle)} disabled={deviceVehicleId !== vehicle.id && gpsSharingVehicleId !== vehicle.id} title={gpsSharingVehicleId === vehicle.id ? 'Stop this device GPS' : 'Share this device GPS'}>{gpsSharingVehicleId === vehicle.id ? <X size={15} /> : <LocateFixed size={15} />}</button>
                      <button className="mini-action" onClick={() => issueDeviceToken(vehicle)} title="Generate device token"><Radio size={15} /></button>
                      <button className="mini-action mini-danger" onClick={() => revokeDeviceToken(vehicle)} title="Revoke device token"><X size={15} /></button>
                    </div>
                  </div>
                ))}</div> : <div className="tracker-empty">Publish a vehicle listing to configure its tracker.</div>}
                {deviceToken && selected && deviceVehicleId === selected.id && <div className="device-setup">
                  <div className="token-warning"><ShieldCheck size={15} /><span>Copy this one-time token now. It is not stored in readable form.</span></div>
                  <div className="token-value"><code>{deviceToken}</code><button onClick={copyDeviceToken} aria-label="Copy device token">{copied ? <Check size={15} /> : <Clipboard size={15} />}</button></div>
                  <span className="code-label">POST {deviceEndpoint}</span>
                  <pre>{`X-Device-Token: ${deviceToken}\nContent-Type: application/json\n\n{"latitude": 13.0827, "longitude": 80.2707, "accuracy": 8}`}</pre>
                  <div className="gps-sharing-control">
                    <button className={`button ${gpsSharingVehicleId === selected.id ? 'button-outline' : 'button-lime'}`} onClick={() => gpsSharingVehicleId === selected.id ? stopGpsSharing() : startGpsSharing(selected)}>
                      {gpsSharingVehicleId === selected.id ? 'Stop sharing GPS' : 'Share this device’s live GPS'} <LocateFixed size={15} />
                    </button>
                    <span>Requires location permission. Updates while this page stays open.</span>
                    {gpsSharingVehicleId === selected.id && <strong className="gps-sharing-status"><i /> GPS SHARING ACTIVE</strong>}
                    {gpsSharingError && <span className="gps-sharing-error" role="alert">{gpsSharingError}</span>}
                  </div>
                  <span className="token-footnote">Only use a trusted device. Rotating the token revokes the previous one.</span>
                </div>}
                {trackedVehicle && <div className="tracker-location">
                  <strong>{trackedVehicle.title} location</strong>
                  {trackedLocation ? <span>{trackedLocation.latitude.toFixed(5)}, {trackedLocation.longitude.toFixed(5)} · updated {new Date(trackedLocation.recorded_at).toLocaleString()}</span> : <span>{trackingError || 'Waiting for first device update...'}</span>}
                </div>}
              </div>
            </div>
          </section>
        )}

        {page === '/trips' && user?.role !== 'owner' && user && (
          <section id="my-trips" className="trips-section page-width">
            <div className="section-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> 03 / MY JOURNEYS</div><h2>Trips in <span>motion.</span></h2><p>Booking status and private live location for active confirmed trips.</p></div></div>
            {bookings.length ? <div className="trip-grid">{bookings.map((booking) => (
              <article className="trip-card" key={booking.id}>
                <div className="trip-top"><span className="trip-id">TRIP / {String(booking.id).padStart(4, '0')}</span><span className={`booking-status status-${booking.status}`}>{booking.status}</span></div>
                <h3>{booking.vehicle.title}</h3><span className="trip-city"><MapPin size={14} />{booking.vehicle.city}</span>
                <div className="trip-dates"><span><small>PICKUP</small><strong>{booking.start_date}</strong></span><ArrowRight size={15} /><span><small>RETURN</small><strong>{booking.end_date}</strong></span></div>
                <div className="trip-bottom"><span>ESTIMATED TOTAL</span><strong>₹{booking.total_amount.toLocaleString('en-IN')}</strong></div>
                {booking.status === 'confirmed' && <a className="button button-outline trip-calendar-link" href={googleCalendarUrl(booking)} target="_blank" rel="noopener noreferrer"><CalendarDays size={15} />Add to Google Calendar</a>}
                {isActiveBooking(booking) && <button className="button button-lime trip-track" onClick={() => viewLiveLocation(booking.vehicle.id)}>Track active ride <Navigation size={15} /></button>}
                {booking.status === 'confirmed' && !isActiveBooking(booking) && <span className="trip-scheduled">Live tracking opens during your confirmed rental dates.</span>}
                {(booking.status === 'pending' || (booking.status === 'confirmed' && booking.start_date > new Date().toISOString().slice(0, 10))) && <button className="button button-outline trip-cancel" onClick={() => cancelCustomerBooking(booking)} disabled={busy}>Cancel booking</button>}
              </article>
            ))}</div> : <div className="panel-empty trips-empty"><CalendarDays size={24} /><strong>No journeys yet.</strong><span>Book a ride and track your request here.</span><Link className="button button-outline" to="/explore">Explore cars <ArrowRight size={15} /></Link></div>}
          </section>
        )}

        {page === '/trips' && user?.role === 'owner' && (
          <section className="trips-section page-width">
            <div className="section-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> 03 / OWNER REQUESTS</div><h2>Every trip starts <span>here.</span></h2><p>Review and respond to requests for your listed vehicles.</p></div><Link className="button button-outline" to="/owner">Open owner studio <ArrowRight size={15} /></Link></div>
            {ownerBookings.length ? <div className="request-list request-page-list">{ownerBookings.map((booking) => (
              <div className="request-row" key={booking.id}>
                <div className="request-avatar">{booking.customer.name.slice(0, 1).toUpperCase()}</div>
                <div className="request-details"><strong>{booking.customer.name}</strong><span>{booking.vehicle.title} · {booking.start_date} — {booking.end_date}</span><span className={`booking-status status-${booking.status}`}>{booking.status}</span></div>
                <div className="request-actions">
                  {booking.status === 'pending' ? <>
                    <button className="approve-button" onClick={() => changeBookingStatus(booking.id, 'confirmed')} aria-label="Confirm booking"><Check size={15} /></button>
                    <button className="reject-button" onClick={() => changeBookingStatus(booking.id, 'cancelled')} aria-label="Decline booking"><X size={15} /></button>
                  </> : <>
                    <span className="request-total">₹{booking.total_amount.toLocaleString('en-IN')}</span>
                    {booking.status === 'confirmed' && <a className="calendar-action" href={googleCalendarUrl(booking)} target="_blank" rel="noopener noreferrer" aria-label={`Add ${booking.vehicle.title} booking to Google Calendar`} title="Add to Google Calendar"><CalendarDays size={15} /></a>}
                  </>}
                </div>
              </div>
            ))}</div> : <div className="panel-empty trips-empty"><CalendarDays size={24} /><strong>No booking requests yet.</strong><span>Requests for your vehicles will appear here.</span></div>}
          </section>
        )}

        {page === '/owner' && user?.role !== 'owner' && (
          <section className="owner-callout page-width" id="my-trips">
            <div><div className="eyebrow"><span className="eyebrow-line" /> 03 / OWN THE JOURNEY</div><h2>Your car could<br /><span>go further.</span></h2><p>Build an owner profile, publish a listing and manage booking requests in your own studio.</p>{user ? <button className="button button-lime" disabled={busy} onClick={becomeOwner}>{busy ? 'SETTING UP...' : 'Become an owner'} <ArrowRight size={16} /></button> : <button className="button button-lime" onClick={() => { setModal('register'); setAccountRole('owner'); }}>Create owner account <ArrowRight size={16} /></button>}</div>
            <div className="callout-art"><span className="art-orbit orbit-a" /><span className="art-orbit orbit-b" /><CarFront size={102} strokeWidth={0.8} /><span className="callout-coord">GPS · LOCATION ON REQUEST</span></div>
          </section>
        )}

        {page === '/' && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> 03 / OWN THE JOURNEY</div><h2>Your car could<br /><span>go further.</span></h2><p>Build an owner profile, publish a listing and manage booking requests in your own studio.</p><Link className="button button-lime" to="/owner">Explore owner tools <ArrowRight size={16} /></Link></div>
            <div className="callout-art"><span className="art-orbit orbit-a" /><span className="art-orbit orbit-b" /><CarFront size={102} strokeWidth={0.8} /><span className="callout-coord">GPS · LOCATION ON REQUEST</span></div>
          </section>
        )}

        {page === '/trips' && !user && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> ACCOUNT / JOURNEYS</div><h2>Your trips,<br /><span>in one place.</span></h2><p>Sign in to see your booking status and any active ride tracking.</p><button className="button button-lime" onClick={() => setModal('login')}>Log in <ArrowRight size={16} /></button></div>
            <div className="callout-art"><CalendarDays size={80} strokeWidth={0.8} /><span className="callout-coord">TRIP HISTORY / 01</span></div>
          </section>
        )}

        {!['/', '/explore', '/favorites', '/map', '/owner', '/trips', '/user', '/calendar', '/settings'].includes(page) && (
          <section className="owner-callout page-width">
            <div><div className="eyebrow"><span className="eyebrow-line" /> PAGE NOT FOUND</div><h2>Wrong turn.<br /><span>Easy fix.</span></h2><p>This DriveShare page does not exist.</p><Link className="button button-lime" to="/">Return home <ArrowRight size={16} /></Link></div>
          </section>
        )}

        {trackingVehicleId && <div className="tracking-float" role="status">
          <span className={trackedLocation ? 'tracking-active' : ''}><Radio size={16} /></span>
          <span><small>{gpsSharingVehicleId === trackingVehicleId ? 'YOUR GPS IS SHARING' : trackedLocation ? 'LAST GPS FIX RECEIVED' : 'WAITING FOR GPS'}</small><strong>{trackedVehicle?.title || 'Selected vehicle'}</strong></span>
          {trackedLocation && <code>{trackedLocation.latitude.toFixed(4)}, {trackedLocation.longitude.toFixed(4)}</code>}
          {trackingError && <span className="tracking-error">{trackingError}</span>}
          <button onClick={() => setTrackingVehicleId(null)} aria-label="Stop tracking view"><X size={16} /></button>
        </div>}
        {compareVehicles.length > 0 && <div className="compare-tray" role="status">
          <div className="compare-tray-copy"><strong>Compare cars · {compareVehicles.length}/3</strong><span>Select at least two listings to compare.</span></div>
          <div className="compare-tray-items">{compareVehicles.map((vehicle) => <button key={vehicle.id} onClick={() => toggleCompare(vehicle)} aria-label={`Remove ${vehicle.title} from comparison`}>{vehicle.title}<X size={12} /></button>)}</div>
          <button className="button button-lime" disabled={compareVehicles.length < 2} onClick={() => setCompareOpen(true)}><Scale size={15} />Compare</button>
          <button className="compare-clear" onClick={() => setCompareVehicles([])}>Clear</button>
        </div>}
      </main>

      <footer className="site-footer page-width">
        <Link className="brand" to="/"><span className="brand-mark"><CarFront size={17} /></span><span>DRIVE<span className="brand-light">SHARE</span></span></Link>
        <span>DESIGNED FOR THE DISTANCE AHEAD</span>
        <span><ShieldCheck size={13} /> Private by design · Drive responsibly</span>
      </footer>

      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss notification"><X size={15} /></button></div>}

      {compareOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCompareOpen(false); }}>
        <section className="modal-card compare-modal" aria-labelledby="compare-heading">
          <button className="modal-close" onClick={() => setCompareOpen(false)} aria-label="Close comparison"><X size={18} /></button>
          <div className="modal-kicker">DISCOVERY / SIDE-BY-SIDE</div>
          <h2 id="compare-heading">Compare your <span>shortlist.</span></h2>
          <p className="modal-intro">Compare key details before you send a booking request.</p>
          <div className="compare-scroll">
            <table className="compare-table">
              <thead><tr><th scope="col">DETAIL</th>{compareVehicles.map((vehicle) => <th scope="col" key={vehicle.id}><img src={vehicle.image_url} alt="" /><strong>{vehicle.title}</strong><button onClick={() => toggleCompare(vehicle)} aria-label={`Remove ${vehicle.title}`}><X size={13} /></button></th>)}</tr></thead>
              <tbody>
                <tr><th scope="row">Daily price</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>₹{Number(vehicle.price_per_day).toLocaleString('en-IN')}</td>)}</tr>
                <tr><th scope="row">City</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.city}</td>)}</tr>
                <tr><th scope="row">Year</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.year}</td>)}</tr>
                <tr><th scope="row">Seats</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.seats}</td>)}</tr>
                <tr><th scope="row">Transmission</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.transmission}</td>)}</tr>
                <tr><th scope="row">Fuel</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.fuel}</td>)}</tr>
                <tr><th scope="row">Owner</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}>{vehicle.owner?.business_name || vehicle.owner?.name || 'Local owner'}</td>)}</tr>
                <tr><th scope="row">Next step</th>{compareVehicles.map((vehicle) => <td key={vehicle.id}><button className="button button-lime compare-book" onClick={() => { setSelected(vehicle); setDates({ start_date: '', end_date: '' }); setCompareOpen(false); setModal('booking'); }}>View / book</button></td>)}</tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>}

      {availabilityVehicle && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAvailabilityVehicle(null); }}>
        <section className="modal-card availability-modal" aria-labelledby="availability-heading">
          <button className="modal-close" onClick={() => setAvailabilityVehicle(null)} aria-label="Close unavailable dates"><X size={18} /></button>
          <div className="modal-kicker">OWNER STUDIO / CALENDAR</div>
          <h2 id="availability-heading">Manage <span>unavailable dates.</span></h2>
          <p className="modal-intro">{availabilityVehicle.title} · Renters cannot request dates you block here.</p>
          <form className="availability-form" onSubmit={saveUnavailablePeriod}>
            <label className="modal-field">First unavailable day<input type="date" required min={today} value={availabilityForm.start_date} onChange={(event) => setAvailabilityForm({ ...availabilityForm, start_date: event.target.value, end_date: availabilityForm.end_date && availabilityForm.end_date < event.target.value ? '' : availabilityForm.end_date })} /></label>
            <label className="modal-field">Last unavailable day<input type="date" required min={availabilityForm.start_date || today} value={availabilityForm.end_date} onChange={(event) => setAvailabilityForm({ ...availabilityForm, end_date: event.target.value })} /></label>
            <button className="button button-lime modal-submit" type="submit" disabled={availabilityBusy || !availabilityForm.start_date || !availabilityForm.end_date}>{availabilityBusy ? 'UPDATING DATES...' : 'Block these dates'} <CalendarDays size={15} /></button>
          </form>
          <div className="unavailable-period-list">
            <span className="panel-index">BLOCKED PERIODS</span>
            {availabilityBusy && unavailablePeriods.length === 0 ? <span className="tracker-empty">Loading calendar…</span> : unavailablePeriods.length ? unavailablePeriods.map((period) => (
              <div className="unavailable-period-row" key={period.id}>
                <span>{period.start_date}{period.end_date !== period.start_date ? ` — ${period.end_date}` : ''}</span>
                <button className="mini-action mini-danger" disabled={availabilityBusy} onClick={() => removeUnavailablePeriod(period)} aria-label={`Remove blocked dates ${period.start_date} through ${period.end_date}`}><X size={14} /></button>
              </div>
            )) : <span className="tracker-empty">No unavailable dates set.</span>}
          </div>
        </section>
      </div>}

      {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
        <div className="modal-card">
          <button className="modal-close" onClick={closeModal} aria-label="Close dialog"><X size={18} /></button>
          {modal === 'google-role' ? <>
            <div className="modal-kicker">GOOGLE SIGN-IN / ACCOUNT TYPE</div>
            <h2>How will you use <span>DriveShare?</span></h2>
            <p className="modal-intro">Choose a renter account to book cars, or an owner account to list vehicles and manage requests. You can upgrade a renter account later.</p>
            <div className="role-select" role="group" aria-label="Choose your account type">
              <button className={accountRole === 'customer' ? 'role-option selected' : 'role-option'} onClick={() => setAccountRole('customer')}><Compass size={15} /><span>Renter</span>{accountRole === 'customer' && <Check size={14} />}</button>
              <button className={accountRole === 'owner' ? 'role-option selected' : 'role-option'} onClick={() => setAccountRole('owner')}><CarFront size={15} /><span>Owner</span>{accountRole === 'owner' && <Check size={14} />}</button>
            </div>
            {accountRole === 'owner' && <div className="owner-signup-fields">
              <div className="form-pair"><label className="modal-field">Business name<input value={ownerForm.business_name} onChange={(event) => setOwnerForm({ ...ownerForm, business_name: event.target.value })} placeholder="Optional" /></label><label className="modal-field">City<input value={ownerForm.city} onChange={(event) => setOwnerForm({ ...ownerForm, city: event.target.value })} placeholder="Your city" /></label></div>
              <label className="modal-field">Phone number <span className="private-tag">PRIVATE</span><input type="tel" value={ownerForm.phone} onChange={(event) => setOwnerForm({ ...ownerForm, phone: event.target.value })} placeholder="Optional" /></label>
            </div>}
            <button className="button button-lime modal-submit" disabled={busy} onClick={completeGoogleSignIn}>{busy ? 'SETTING UP ACCOUNT...' : `Continue as ${accountRole === 'owner' ? 'owner' : 'renter'}`} <ArrowRight size={16} /></button>
            <p className="firebase-setup-hint">For existing accounts, DriveShare keeps the account type already saved to that account.</p>
          </> : modal === 'booking' && selected ? <>
            <div className="modal-kicker">RESERVATION / REQUEST</div>
            <h2>Make it <span>your ride.</span></h2>
            <div className="modal-vehicle"><img src={selected.image_url} alt="" /><div><strong>{selected.title}</strong><span>{selected.year} · {selected.city} · ₹{Number(selected.price_per_day).toLocaleString('en-IN')} / day</span></div></div>
            <div className="booking-owner"><CircleUserRound size={16} /><span>OWNER</span><strong>{selected.owner?.name || 'Local owner'}</strong></div>
            <label className="modal-field">Pickup date<input type="date" min={today} value={dates.start_date} onChange={(event) => setDates({ ...dates, start_date: event.target.value, end_date: dates.end_date && dates.end_date < event.target.value ? '' : dates.end_date })} /></label>
            <label className="modal-field">Return date<input type="date" min={dates.start_date || today} value={dates.end_date} onChange={(event) => setDates({ ...dates, end_date: event.target.value })} /></label>
            <div className={`booking-availability availability-${bookingAvailability}`} role="status" aria-live="polite">
              {bookingAvailability === 'idle' && 'Choose pickup and return dates to check availability.'}
              {bookingAvailability === 'checking' && 'Checking these dates…'}
              {bookingAvailability === 'available' && 'These dates appear available. The owner still needs to confirm your request.'}
              {bookingAvailability === 'unavailable' && 'These dates are unavailable. Please choose another range.'}
              {bookingAvailability === 'error' && (bookingAvailabilityMessage || 'Could not check availability. Please retry.')}
            </div>
            <p className="privacy-line"><ShieldCheck size={14} /> Exact vehicle location is only shared during an active, confirmed trip.</p>
            <button className="button button-lime modal-submit" disabled={busy || bookingAvailability !== 'available'} onClick={submitBooking}>{busy ? 'SENDING REQUEST...' : 'Send booking request'} <ArrowRight size={16} /></button>
          </> : <>
            <div className="modal-kicker">{modal === 'login' ? 'WELCOME BACK' : 'JOIN THE NETWORK'}</div>
            <h2>{modal === 'login' ? <>Enter the <span>open road.</span></> : <>Create your <span>account.</span></>}</h2>
            <p className="modal-intro">{modal === 'login' ? 'Sign in to review trips, bookings and owner tools.' : 'One account for finding rides or sharing your own.'}</p>
            {modal === 'register' && <>
              <div className="role-select" role="group" aria-label="Account type">
                <button className={accountRole === 'customer' ? 'role-option selected' : 'role-option'} onClick={() => setAccountRole('customer')}><Compass size={15} /><span>Renter</span>{accountRole === 'customer' && <Check size={14} />}</button>
                <button className={accountRole === 'owner' ? 'role-option selected' : 'role-option'} onClick={() => setAccountRole('owner')}><CarFront size={15} /><span>Owner</span>{accountRole === 'owner' && <Check size={14} />}</button>
              </div>
              <label className="modal-field">Full name<input name="name" autoComplete="name" value={authForm.name} onChange={updateAuthForm} placeholder="Your name" /></label>
            </>}
            <label className="modal-field">Email address<input name="email" type="email" autoComplete="email" value={authForm.email} onChange={updateAuthForm} placeholder="you@example.com" /></label>
            <label className="modal-field">Password<input name="password" type="password" autoComplete={modal === 'login' ? 'current-password' : 'new-password'} value={authForm.password} onChange={updateAuthForm} placeholder="At least 8 characters" /></label>
            {modal === 'register' && accountRole === 'owner' && <div className="owner-signup-fields">
              <div className="form-pair"><label className="modal-field">Business name<input value={ownerForm.business_name} onChange={(event) => setOwnerForm({ ...ownerForm, business_name: event.target.value })} placeholder="Optional" /></label><label className="modal-field">City<input value={ownerForm.city} onChange={(event) => setOwnerForm({ ...ownerForm, city: event.target.value })} placeholder="Your city" /></label></div>
              <label className="modal-field">Phone number <span className="private-tag">PRIVATE</span><input type="tel" value={ownerForm.phone} onChange={(event) => setOwnerForm({ ...ownerForm, phone: event.target.value })} placeholder="Optional" /></label>
            </div>}
            <button className="button button-lime modal-submit" disabled={busy} onClick={authenticate}>{busy ? 'PLEASE WAIT...' : modal === 'login' ? 'Sign in' : 'Create account'} <ArrowRight size={16} /></button>
            <div className="auth-divider"><span>OR</span></div>
            <button className="google-button" disabled={busy || !isFirebaseConfigured()} onClick={authenticateWithGoogle}><span className="google-g">G</span>Continue with Google</button>
            {!isFirebaseConfigured() && <p className="firebase-setup-hint">Google sign-in will be available after the Firebase project configuration is added.</p>}
            <button className="auth-switch" onClick={() => { setNotice(''); setModal(modal === 'login' ? 'register' : 'login'); }}>{modal === 'login' ? 'New to DriveShare? Create an account' : 'Already have an account? Sign in'}</button>
          </>}
        </div>
      </div>}
    </div>
  );
}

export default App;
