"use strict";

(() => {
  let mapSequence = 0;
  const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

  function createMap(container) {
    mapSequence += 1;
    const mapId = `delivery-map-${mapSequence}`;
    container.innerHTML = `
      <section class="delivery-tracking" aria-label="نقشهٔ زندهٔ سفارش" aria-live="off">
        <div class="delivery-heading">
          <div><span class="delivery-kicker">FLAME & CRAFT · LIVE DELIVERY</span><h3>مسیر تحویل سفارش</h3></div>
          <span class="delivery-simulation-badge"><i></i> شبیه‌سازی زنده</span>
        </div>
        <p class="delivery-notice">موقعیت‌ها و حرکت پیک در این نسخه فرضی هستند و از GPS واقعی استفاده نمی‌کنند.</p>
        <div class="delivery-map-frame">
          <svg class="delivery-map" viewBox="0 0 100 100" role="img" aria-label="نقشهٔ مسیر فرضی پیک از رستوران تا مقصد">
            <defs>
              <pattern id="${mapId}-grid" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M 8 0 L 0 0 0 8" fill="none" stroke="#ffffff" stroke-opacity=".035" stroke-width=".25"/></pattern>
              <radialGradient id="${mapId}-glow"><stop offset="0" stop-color="#ff642d" stop-opacity=".32"/><stop offset="1" stop-color="#ff642d" stop-opacity="0"/></radialGradient>
            </defs>
            <rect width="100" height="100" rx="4" fill="#17211f"/>
            <rect width="100" height="100" fill="url(#${mapId}-grid)"/>
            <g class="delivery-blocks">
              <path d="M2 4h15v14H2zm22 2h17v18H24zm27-4h17v16H51zm26 5h20v16H77zM3 29h19v16H3zm28 2h15v19H31zm25-9h16v26H56zm22 1h19v20H78zM1 54h18v18H1zm26 1h20v17H27zm29-2h15v18H56zm23 1h18v17H79zM5 78h17v18H5zm25-2h17v20H30zm26 2h18v18H56zm25-2h15v19H81z"/>
            </g>
            <g class="delivery-roads">
              <path d="M-5 25C18 30 33 23 50 28S79 34 105 27M-5 50C18 44 31 56 50 49S81 45 105 52M-5 75C18 69 34 81 53 73S82 68 105 77"/>
              <path d="M23-5C27 16 21 29 27 48S33 76 27 105M51-5C46 16 56 31 50 50S45 77 53 105M77-5C72 15 83 30 77 49S73 76 81 105"/>
            </g>
            <g class="delivery-street-labels"><text x="35" y="13">خیابان آفتاب</text><text x="68" y="61">بلوار مرکزی</text><text x="10" y="91">محلهٔ فلیم</text></g>
            <polyline class="delivery-route-shadow" points=""/>
            <polyline class="delivery-route" points=""/>
            <circle class="delivery-destination-pulse" cx="0" cy="0" r="8" fill="url(#${mapId}-glow)"/>
            <g class="delivery-origin-marker" transform="translate(0 0)">
              <circle r="4.3" fill="#171c19" stroke="#b8d772" stroke-width="1.1"/>
              <path d="M-1.8 0 0-1.7 1.8 0v2h-3.6z" fill="#b8d772"/>
            </g>
            <g class="delivery-destination-marker" transform="translate(0 0)">
              <circle r="4.1" fill="#251a16" stroke="#ffb23e" stroke-width="1.1"/>
              <path d="M0-2.2a1.4 1.4 0 0 0-1.4 1.4c0 1.2 1.4 2.8 1.4 2.8S1.4.4 1.4-.8A1.4 1.4 0 0 0 0-2.2zm0 1.9a.6.6 0 1 1 0-1.2.6.6 0 0 1 0 1.2" fill="#ffb23e"/>
            </g>
            <g class="delivery-courier-marker" transform="translate(0 0)">
              <circle r="5.7" fill="#ff642d" fill-opacity=".16"/>
              <circle r="3.1" fill="#ff642d" stroke="#fff1e9" stroke-width=".65"/>
              <path d="M-1.6.6h2.5l-.8-1.4h-1.2m1.7 0 .8 1.4h1.2m-4.3 1a.65.65 0 1 0 0-1.3.65.65 0 0 0 0 1.3m3.3 0a.65.65 0 1 0 0-1.3.65.65 0 0 0 0 1.3" fill="none" stroke="#fff" stroke-width=".38" stroke-linecap="round" stroke-linejoin="round"/>
            </g>
            <g class="delivery-map-legend"><circle cx="7" cy="8" r="1.6" fill="#b8d772"/><text x="10" y="8.7">رستوران</text><circle cx="7" cy="14" r="1.6" fill="#ffb23e"/><text x="10" y="14.7">مقصد فرضی</text></g>
          </svg>
          <div class="delivery-map-compass" aria-hidden="true">N<br>↑</div>
        </div>
        <div class="delivery-trip-info">
          <div class="delivery-location"><span class="delivery-live-dot"></span><span class="delivery-location-label"></span></div>
          <div class="delivery-destination-label"></div>
        </div>
        <div class="delivery-progress"><div class="delivery-progress-fill"></div></div>
        <div class="delivery-metrics">
          <div><small>پیشرفت مسیر</small><strong class="delivery-progress-value"></strong></div>
          <div><small>زمان تقریبی</small><strong class="delivery-eta"></strong></div>
          <div><small>پیک</small><strong>فلیم‌رایدر <span>۰۷</span></strong></div>
        </div>
        <div class="delivery-arrival" role="status" aria-live="polite" hidden><span class="delivery-arrival-icon">✓</span><div><strong>سفارش با موفقیت تحویل شد</strong><p>پیک به مقصد فرضی رسید؛ نوش جان و لحظه‌هاتان خوش!</p></div></div>
        <p class="delivery-updated">به‌روزرسانی خودکار هر ثانیه <span class="delivery-updated-time"></span></p>
      </section>`;
  }

  function mount(container, tracking) {
    if (!container || !tracking) return;
    if (!container.querySelector(".delivery-tracking")) createMap(container);
    const root = container.querySelector(".delivery-tracking");
    const pointList = Array.isArray(tracking.route) ? tracking.route : [];
    const points = pointList.map(point => `${number(point.x)},${number(point.y)}`).join(" ");
    const svg = root.querySelector(".delivery-map");
    svg.querySelector(".delivery-route-shadow").setAttribute("points", points);
    svg.querySelector(".delivery-route").setAttribute("points", points);
    const courier = tracking.courier || tracking.origin;
    const moveMarker = (selector, point) => svg.querySelector(selector).setAttribute("transform", `translate(${number(point.x)} ${number(point.y)})`);
    moveMarker(".delivery-origin-marker", tracking.origin);
    moveMarker(".delivery-destination-marker", tracking.destination);
    moveMarker(".delivery-courier-marker", courier);
    svg.querySelector(".delivery-destination-pulse").setAttribute("cx", number(tracking.destination.x));
    svg.querySelector(".delivery-destination-pulse").setAttribute("cy", number(tracking.destination.y));
    root.querySelector(".delivery-location-label").textContent = tracking.locationLabel || "پیک در مسیر است";
    root.querySelector(".delivery-destination-label").textContent = `مقصد فرضی: ${tracking.destination.label}`;
    root.querySelector(".delivery-progress-fill").style.width = `${Math.max(0, Math.min(100, number(tracking.progress)))}%`;
    root.querySelector(".delivery-progress-value").textContent = `${new Intl.NumberFormat("fa-IR").format(number(tracking.progress))}٪`;
    root.querySelector(".delivery-eta").textContent = tracking.status === "delivered"
      ? "تحویل شد"
      : `${new Intl.NumberFormat("fa-IR").format(number(tracking.etaSeconds))} ثانیه`;
    root.querySelector(".delivery-arrival").hidden = tracking.status !== "delivered";
    root.classList.toggle("is-delivered", tracking.status === "delivered");
    root.querySelector(".delivery-updated-time").textContent = new Date().toLocaleTimeString("fa-IR");
  }

  window.DeliveryMap = { mount };
})();
