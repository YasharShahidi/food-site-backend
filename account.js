"use strict";

(() => {
  const $ = selector => document.querySelector(selector);
  const authView = $("#authView");
  const dashboard = $("#dashboard");
  const authError = $("#authError");
  const statusLabels = {
    pending: "در انتظار تأیید",
    preparing: "در حال آماده‌سازی",
    dispatched: "پیک در مسیر",
    delivered: "تحویل موفق",
    cancelled: "لغوشده"
  };
  let customerData = null;
  let busy = false;
  let trackingBusy = false;

  function showAuth(mode = "register") {
    authView.hidden = false;
    dashboard.hidden = true;
    $("#logoutButton").hidden = true;
    setAuthMode(mode);
  }

  function setAuthMode(mode) {
    const registering = mode === "register";
    $("#registerForm").hidden = !registering;
    $("#loginForm").hidden = registering;
    $("#registerTab").classList.toggle("active", registering);
    $("#loginTab").classList.toggle("active", !registering);
    $("#authTitle").textContent = registering ? "به خانوادهٔ فلیم خوش آمدید" : "ورود به حساب کاربری";
    $("#authDescription").textContent = registering
      ? "برای ساخت حساب، فرم ثبت‌نام را تکمیل کنید. در دفعات بعد وارد حساب خود شوید."
      : "با ایمیل و رمز عبوری که هنگام ثبت‌نام انتخاب کردید وارد شوید.";
    authError.textContent = "";
  }

  function showDashboard(data) {
    customerData = data;
    authView.hidden = true;
    dashboard.hidden = false;
    $("#logoutButton").hidden = false;
    $("#welcomeName").textContent = `سلام، ${data.customer.name}`;
    $("#pointsValue").textContent = new Intl.NumberFormat("fa-IR").format(data.customer.loyaltyPoints);
    $("#ordersValue").textContent = new Intl.NumberFormat("fa-IR").format(data.orders.length);
    $("#addressesValue").textContent = new Intl.NumberFormat("fa-IR").format(data.addresses.length);
    $("#referralCode").textContent = data.customer.referralCode;

    const profile = $("#profileForm");
    profile.elements.name.value = data.customer.name;
    profile.elements.email.value = data.customer.email;
    profile.elements.phone.value = data.customer.phone;
    renderAddresses(data.addresses);
    renderOrders(data.orders);
    refreshTracking();
  }

  function renderAddresses(addresses) {
    const root = $("#addressList");
    root.replaceChildren();
    if (!addresses.length) {
      root.innerHTML = '<div class="empty">هنوز نشانی‌ای ذخیره نشده است.</div>';
      return;
    }
    for (const address of addresses) {
      const card = document.createElement("article");
      card.className = "record";
      const head = document.createElement("div");
      head.className = "record-head";
      const title = document.createElement("strong");
      title.textContent = address.label;
      const flag = document.createElement("span");
      flag.className = "status";
      flag.textContent = address.is_default ? "پیش‌فرض" : "";
      head.append(title, flag);
      const text = document.createElement("p");
      text.textContent = address.address;
      card.append(head, text);

      const actions = document.createElement("div");
      actions.className = "record-actions";
      if (!address.is_default) {
        const makeDefault = document.createElement("button");
        makeDefault.className = "button";
        makeDefault.type = "button";
        makeDefault.textContent = "انتخاب به‌عنوان پیش‌فرض";
        makeDefault.addEventListener("click", () => updateAddress(`/api/customer/addresses/${address.id}/default`, "PATCH"));
        actions.append(makeDefault);
      }
      const remove = document.createElement("button");
      remove.className = "button danger";
      remove.type = "button";
      remove.textContent = "حذف";
      remove.addEventListener("click", () => updateAddress(`/api/customer/addresses/${address.id}`, "DELETE"));
      actions.append(remove);
      card.append(actions);
      root.append(card);
    }
  }

  function renderOrders(orders) {
    const root = $("#orderList");
    root.replaceChildren();
    if (!orders.length) {
      root.innerHTML = '<div class="empty">هنوز سفارشی با این حساب ثبت نشده است. سفارش‌های بعدی در این بخش نمایش داده می‌شوند.</div>';
      return;
    }
    for (const order of orders) {
      const card = document.createElement("article");
      card.className = "record";
      card.dataset.orderReference = order.reference;
      const head = document.createElement("div");
      head.className = "record-head";
      const ref = document.createElement("strong");
      ref.textContent = order.reference;
      const status = document.createElement("span");
      status.className = "status order-status";
      status.textContent = statusLabels[order.status] || order.status;
      head.append(ref, status);
      const detail = document.createElement("p");
      const date = new Date(order.created_at).toLocaleString("fa-IR");
      const itemNames = order.items.map(item => `${item.qty} × ${item.name}`).join("، ");
      const total = new Intl.NumberFormat("fa-IR", { style: "currency", currency: "USD" }).format(order.total_cents / 100);
      const delivery = order.delivery_mode === "scheduled" && order.scheduled_at
        ? ` · زمان تحویل: ${new Date(order.scheduled_at).toLocaleString("fa-IR")}`
        : " · تحویل در سریع‌ترین زمان";
      detail.textContent = `${date} · ${total}${delivery}\n${itemNames}`;
      card.append(head, detail);
      if (["dispatched", "delivered"].includes(order.status)) ensureTrackingPanel(card, order.tracking);
      root.append(card);
    }
  }

  function ensureTrackingPanel(card, tracking) {
    let panel = card.querySelector(".account-tracking");
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "account-tracking";
      panel.dataset.trackingReference = card.dataset.orderReference;
      const mapHost = document.createElement("div");
      mapHost.className = "delivery-map-host";
      panel.append(mapHost);
      const trackingError = document.createElement("p");
      trackingError.className = "delivery-error";
      trackingError.setAttribute("role", "alert");
      trackingError.hidden = true;
      panel.append(trackingError);
      card.append(panel);
    }
    if (tracking) {
      panel.querySelector(".delivery-error").hidden = true;
      window.DeliveryMap.mount(panel.querySelector(".delivery-map-host"), tracking);
    }
  }

  async function refreshTracking() {
    if (trackingBusy || dashboard.hidden) return;
    trackingBusy = true;
    try {
      const result = await request("/api/customer/tracking", { cache: "no-store" });
      for (const trip of result.trips) {
        const card = [...document.querySelectorAll("[data-order-reference]")]
          .find(item => item.dataset.orderReference === trip.reference);
        if (!card) continue;
        const status = card.querySelector(".order-status");
        status.textContent = statusLabels[trip.tracking.status] || trip.tracking.status;
        ensureTrackingPanel(card, trip.tracking);
      }
    } catch (error) {
      document.querySelectorAll(".account-tracking .delivery-error").forEach(message => {
        message.textContent = `به‌روزرسانی موقعیت پیک انجام نشد: ${error.message}`;
        message.hidden = false;
      });
    } finally {
      trackingBusy = false;
    }
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }
    });
    const body = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error(body?.error || "درخواست انجام نشد.");
    return body;
  }

  async function refreshSession() {
    try {
      showDashboard(await request("/api/customer/session", { cache: "no-store" }));
    } catch (error) {
      if (error.message.includes("وارد حساب")) showAuth(new URLSearchParams(location.search).has("login") ? "login" : "register");
      else {
        showAuth("register");
        authError.textContent = error.message;
      }
    }
  }

  async function submitAuth(form, url) {
    if (busy) return;
    busy = true;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    authError.textContent = "";
    try {
      await request(url, {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      form.reset();
      await refreshSession();
      history.replaceState(null, "", "/account");
    } catch (error) {
      authError.textContent = error.message;
    } finally {
      button.disabled = false;
      busy = false;
    }
  }

  async function updateAddress(url, method) {
    $("#addressError").textContent = "";
    try {
      await request(url, { method });
      await refreshSession();
    } catch (error) {
      $("#addressError").textContent = error.message;
    }
  }

  $("#registerTab").addEventListener("click", () => setAuthMode("register"));
  $("#loginTab").addEventListener("click", () => setAuthMode("login"));
  $("#registerForm").addEventListener("submit", event => {
    event.preventDefault();
    if (event.currentTarget.reportValidity()) submitAuth(event.currentTarget, "/api/customer/register");
  });
  $("#loginForm").addEventListener("submit", event => {
    event.preventDefault();
    if (event.currentTarget.reportValidity()) submitAuth(event.currentTarget, "/api/customer/login");
  });
  $("#reloadButton").addEventListener("click", refreshSession);
  $("#logoutButton").addEventListener("click", async () => {
    try {
      await request("/api/customer/logout", { method: "POST" });
      showAuth("login");
      history.replaceState(null, "", "/account?login");
    } catch (error) {
      $("#addressError").textContent = error.message;
    }
  });

  $("#profileForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    $("#profileMessage").textContent = "";
    try {
      const result = await request("/api/customer/profile", {
        method: "PATCH",
        body: JSON.stringify({ name: form.elements.name.value, phone: form.elements.phone.value })
      });
      customerData.customer = result.customer;
      $("#welcomeName").textContent = `سلام، ${result.customer.name}`;
      $("#profileMessage").textContent = "اطلاعات حساب ذخیره شد.";
    } catch (error) {
      $("#profileMessage").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  $("#addressForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    $("#addressError").textContent = "";
    try {
      await request("/api/customer/addresses", {
        method: "PUT",
        body: JSON.stringify({
          label: form.elements.label.value,
          address: form.elements.address.value,
          isDefault: form.elements.isDefault.checked
        })
      });
      form.reset();
      await refreshSession();
    } catch (error) {
      $("#addressError").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  $("#shareReferral").addEventListener("click", async () => {
    const text = `کد معرفی فلیم اَند کرافت: ${$("#referralCode").textContent}`;
    try {
      if (navigator.share) await navigator.share({ title: "دعوت به فلیم اَند کرافت", text, url: location.origin });
      else {
        await navigator.clipboard.writeText(text);
        $("#referralMessage").textContent = "کد معرفی کپی شد.";
      }
    } catch (error) {
      if (error.name !== "AbortError") $("#referralMessage").textContent = "اشتراک‌گذاری انجام نشد.";
    }
  });

  refreshSession();
  window.setInterval(refreshTracking, 1000);
})();
