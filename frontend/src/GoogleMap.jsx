import { useEffect, useRef, useState } from 'react';

let mapsPromise;
let mapsAuthFailed = false;
const cityCenters = {
  ahmedabad: { lat: 23.0225, lng: 72.5714 },
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  coimbatore: { lat: 11.0168, lng: 76.9558 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  jaipur: { lat: 26.9124, lng: 75.7873 },
  kochi: { lat: 9.9312, lng: 76.2673 },
  kolkata: { lat: 22.5726, lng: 88.3639 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  pune: { lat: 18.5204, lng: 73.8567 },
  surat: { lat: 21.1702, lng: 72.8311 },
};

function loadGoogleMaps() {
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!key) return Promise.resolve(null);
  window.gm_authFailure = () => {
    mapsAuthFailed = true;
    window.dispatchEvent(new Event('driveshare-maps-auth-failure'));
  };
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (mapsPromise) return mapsPromise;

  mapsPromise = new Promise((resolve, reject) => {
    const callbackName = '__driveShareMapsReady';
    window[callbackName] = () => {
      delete window[callbackName];
      resolve(window.google.maps);
    };
    const script = document.createElement('script');
    script.id = 'google-maps-sdk';
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=${callbackName}&loading=async`;
    script.async = true;
    script.onerror = () => {
      delete window[callbackName];
      mapsPromise = null;
      reject(new Error('Google Maps could not load. Check the API key and Maps JavaScript API settings.'));
    };
    document.head.appendChild(script);
  });
  return mapsPromise;
}

function openStreetMapTiles(center, city) {
  const cityCenter = cityCenters[(city || '').trim().toLowerCase()];
  const point = center || cityCenter;
  const zoom = center ? 15 : cityCenter ? 11 : 4;
  const tileCount = 2 ** zoom;
  const latitude = Math.max(-85.05112878, Math.min(85.05112878, point?.lat ?? 20.5937));
  const longitude = point?.lng ?? 78.9629;
  const radians = (latitude * Math.PI) / 180;
  const tileX = ((longitude + 180) / 360) * tileCount;
  const tileY = ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * tileCount;
  const baseX = Math.floor(tileX);
  const baseY = Math.floor(tileY);
  const tiles = [];
  for (let row = -1; row <= 1; row += 1) {
    for (let column = -1; column <= 1; column += 1) {
      const x = ((baseX + column) % tileCount + tileCount) % tileCount;
      const y = baseY + row;
      tiles.push({
        key: `${zoom}/${x}/${y}`,
        url: y < 0 || y >= tileCount ? null : `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`,
      });
    }
  }
  return {
    tiles,
    left: `calc(50% - ${256 + (tileX - baseX) * 256}px)`,
    top: `calc(50% - ${256 + (tileY - baseY) * 256}px)`,
    hasMarker: Boolean(center || cityCenter),
  };
}

function openStreetMapUrl(center, city) {
  const cityCenter = cityCenters[(city || '').trim().toLowerCase()];
  const point = center || cityCenter || { lat: 20.5937, lng: 78.9629 };
  const zoom = center ? 15 : cityCenter ? 11 : 4;
  return `https://www.openstreetmap.org/?mlat=${point.lat}&mlon=${point.lng}#map=${zoom}/${point.lat}/${point.lng}`;
}

function openStreetMapEmbedUrl(center, city) {
  const cityCenter = cityCenters[(city || '').trim().toLowerCase()];
  const point = center || cityCenter || { lat: 20.5937, lng: 78.9629 };
  const span = center ? 0.08 : cityCenter ? 0.35 : 35;
  const west = Math.max(-180, point.lng - span);
  const east = Math.min(180, point.lng + span);
  const south = Math.max(-85, point.lat - span / 1.5);
  const north = Math.min(85, point.lat + span / 1.5);
  const bbox = [west, south, east, north].join(',');
  const marker = center || cityCenter ? `&marker=${point.lat},${point.lng}` : '';
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik${marker}`;
}


export async function reverseGeocodeArea(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('The GPS coordinates are not valid.');
  }

  const formatAddress = (address = {}) => {
    const area = address.neighbourhood || address.suburb || address.quarter
      || address.city_district || address.borough || address.hamlet;
    const city = address.city || address.town || address.village
      || address.municipality || address.county;
    const region = address.state_district || address.state;
    return [...new Set([area, city, region].filter(Boolean))].slice(0, 3).join(', ');
  };

  // Prefer Google's detailed address components when the key is configured.
  try {
    const maps = await loadGoogleMaps();
    if (maps && !mapsAuthFailed) {
      const result = await new Promise((resolve, reject) => {
        new maps.Geocoder().geocode(
          { location: { lat: latitude, lng: longitude } },
          (matches, status) => {
            if (status === 'OK') resolve(matches || []);
            else if (status === 'ZERO_RESULTS') resolve([]);
            else reject(new Error(status));
          },
        );
      });
      const components = result.flatMap((item) => item.address_components || []);
      const findName = (types) => components.find((component) =>
        types.some((type) => component.types.includes(type)),
      )?.long_name;
      const area = findName([
        'neighborhood', 'sublocality_level_1', 'sublocality_level_2',
        'sublocality', 'administrative_area_level_3',
      ]);
      const city = findName(['locality', 'postal_town', 'administrative_area_level_2']);
      const region = findName(['administrative_area_level_1']);
      const name = [...new Set([area, city, region].filter(Boolean))].slice(0, 3).join(', ');
      if (name) return name;
    }
  } catch {
    // Continue with the no-key OpenStreetMap geocoder below.
  }

  // Key-free reverse geocoding: one request per explicit "Use my location" action.
  const query = new URLSearchParams({
    format: 'jsonv2',
    lat: String(latitude),
    lon: String(longitude),
    zoom: '18',
    addressdetails: '1',
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${query}`, {
    headers: { 'Accept-Language': 'en' },
  });
  if (!response.ok) {
    throw new Error('The area-name service is temporarily unavailable. Your GPS coordinates are still available.');
  }
  const result = await response.json();
  const name = formatAddress(result.address);
  if (!name) {
    throw new Error('No nearby area name was returned. Your GPS coordinates are still available.');
  }
  return name;
}

export default function GoogleMap({ city, center, title = 'DriveShare map' }) {
  const element = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const [status, setStatus] = useState('loading');
  const [placeQuery, setPlaceQuery] = useState('');
  const [searchError, setSearchError] = useState('');

  function searchPlace(event) {
    event.preventDefault();
    const query = placeQuery.trim();
    if (!query) return;
    if (!window.google?.maps || !map.current) {
      setSearchError('Place search is available when Google Maps is connected. Open the interactive OpenStreetMap link to explore manually.');
      return;
    }
    setSearchError('');
    new window.google.maps.Geocoder().geocode({ address: query }, (results, resultStatus) => {
      if (resultStatus !== 'OK' || !results?.[0]?.geometry?.location) {
        setSearchError('We could not find that place. Try a city, area, landmark or full address.');
        return;
      }
      const destination = results[0].geometry.location;
      map.current.panTo(destination);
      map.current.setZoom(15);
      if (marker.current) marker.current.setPosition(destination);
      else marker.current = new window.google.maps.Marker({ map: map.current, position: destination, title: results[0].formatted_address });
      marker.current.setTitle(results[0].formatted_address);
    });
  }

  useEffect(() => {
    let cancelled = false;
    const handleAuthFailure = () => {
      mapsAuthFailed = true;
      setStatus('auth-error');
    };
    window.addEventListener('driveshare-maps-auth-failure', handleAuthFailure);
    loadGoogleMaps().then((maps) => {
      if (cancelled) return;
      if (!maps) {
        setStatus('no-key');
        return;
      }
      if (mapsAuthFailed) {
        setStatus('auth-error');
        return;
      }
      map.current = new maps.Map(element.current, {
        center: { lat: 20.5937, lng: 78.9629 },
        zoom: 4,
        disableDefaultUI: false,
        zoomControl: true,
        zoomControlOptions: { position: window.google.maps.ControlPosition.RIGHT_BOTTOM },
        mapTypeControl: true,
        mapTypeControlOptions: { position: window.google.maps.ControlPosition.TOP_RIGHT },
        scaleControl: true,
        streetViewControl: false,
        fullscreenControl: false,
        gestureHandling: 'greedy',
        styles: [
          { elementType: 'geometry', stylers: [{ color: '#101a2c' }] },
          { elementType: 'labels.text.fill', stylers: [{ color: '#a7bad2' }] },
          { elementType: 'labels.text.stroke', stylers: [{ color: '#101a2c' }] },
          { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#24334d' }] },
          { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#091221' }] },
        ],
      });
      setStatus(mapsAuthFailed ? 'auth-error' : 'ready');
    }).catch(() => {
      if (!cancelled) setStatus('error');
    });
    return () => {
      cancelled = true;
      window.removeEventListener('driveshare-maps-auth-failure', handleAuthFailure);
    };
  }, []);

  useEffect(() => {
    if (status !== 'ready' || !map.current || !window.google?.maps) return;
    if (center) {
      map.current.setCenter(center);
      map.current.setZoom(15);
      if (marker.current) {
        marker.current.setPosition(center);
      } else {
        marker.current = new window.google.maps.Marker({ map: map.current, position: center, title });
      }
      marker.current.setTitle(title);
    } else {
      marker.current?.setMap(null);
      marker.current = null;
      const cityCenter = cityCenters[(city || '').trim().toLowerCase()];
      map.current.setCenter(cityCenter || { lat: 20.5937, lng: 78.9629 });
      map.current.setZoom(cityCenter ? 11 : 4);
    }
  }, [center, city, status, title]);

  const fallbackMap = openStreetMapTiles(center, city);
  return (
    <div className="map-shell">
      {status === 'ready' && <form className="map-place-search" onSubmit={searchPlace}>
        <input value={placeQuery} onChange={(event) => setPlaceQuery(event.target.value)} placeholder="Search another place or landmark" aria-label="Search map location" />
        <button type="submit">Go</button>
      </form>}
      {searchError && <div className="map-search-error" role="status">{searchError}</div>}
      <div className={`map-canvas ${status !== 'ready' ? 'map-hidden' : ''}`} ref={element} aria-label={title} aria-hidden={status !== 'ready'} />
      {status !== 'ready' && (
        <>
          <div className="map-fallback" role="group" aria-label={`${title} using OpenStreetMap`}>
            <iframe
              title={`${title} interactive OpenStreetMap`}
              src={openStreetMapEmbedUrl(center, city)}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
            <div className="osm-map-links">
              <a href={openStreetMapUrl(center, city)} target="_blank" rel="noopener noreferrer">Open interactive map</a>
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
            </div>
          </div>
          <span className="map-provider-badge">OpenStreetMap · free map</span>
        </>
      )}
      <span className="map-caption">{center ? 'GPS LOCATION FIX' : 'CITY SEARCH AREA'}</span>
    </div>
  );
}
