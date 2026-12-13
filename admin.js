"use strict";

(() => {
  const $ = selector => document.querySelector(selector);
  const loginView = $("#loginView");
  const dashboard = $("#dashboard");
  let csrfToken = "";
  let busy = false;
  let deliveryRefreshBusy = false;
  let deliveryRefreshTimer = null;
  const statusLabels = {
    pending: "در انتظار تأیید",
    preparing: "در حال آماده‌سازی",
    dispatched: "پیک در مسیر",
    delivered: "تحویل موفق",
    cancelled: "لغوشده"
  };
  const translations = {
    "The Double Smash": "دابل اسمش",
    "Green Chile Crunch": "گرین چیلی کرانچ",
    "Hot Honey Bird": "مرغ هات هانی",
    "The Crispy Classic": "کلاسیک ترد",
    "Dirty Bird Fries": "سیب‌زمینی دِرتی بِرد",
    "Truffle Parmesan Fries": "سیب‌زمینی ترافل و پارمزان",
    "Brown Butter Shake": "میلک‌شیک کرهٔ قهوه‌ای",
    "Skillet Cookie": "کوکی تابه‌ای",
    "The Classic Smash": "اسمش کلاسیک",
    "Midday Melt-Down Combo": "پکیج ناهار ویژه",
    "Your Custom Burger": "برگر سفارشی",
    "Extra American cheese": "پنیر آمریکایی اضافه",
    "Crispy bacon": "بیکن ترد",
    "Pickled jalapeños": "هالوپینوی ترشی",
    "Extra sauce on the side": "سس اضافه در ظرف جدا",
    "Add a little heat": "کمی تندی اضافه",
    "Brioche": "بریوش",
    "Potato bun": "نان سیب‌زمینی",
    "Single": "تک",
    "Double": "دوبل",
    "Triple": "سه‌لایه",
    "American": "آمریکن",
    "Smoked cheddar": "چدار دودی",
    "No cheese": "بدون پنیر",
    "Crispy onions": "پیاز ترد",
    "Flame sauce": "سس فلیم",
    "Green goddess": "سس گرین گادس",
    "No sauce": "بدون سس",
    "Smash burger, fries & house lemonade": "برگر اسمش، سیب‌زمینی و لیموناد مخصوص"
  };
  const translate = value => translations[value] || value;
  const statusActions = {
    pending: [["preparing", "شروع آماده‌سازی"], ["cancelled", "لغو سفارش"]],
    preparing: [["dispatched", "ارسال به پیک"], ["cancelled", "لغو سفارش"]],
    dispatched: [],
    delivered: [],
    cancelled: []
  };

  function showLogin() {
    loginView.hidden = false;
    dashboard.hidden = true;
    csrfToken = "";
    if (deliveryRefreshTimer) window.clearInterval(deliveryRefreshTimer);
    deliveryRefreshTimer = null;
  }

  function showDashboard() {
    loginView.hidden = true;
    dashboard.hidden = false;
  }

  async function api(url, options = {}) {
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    if (options.body) headers["Content-Type"] = "application/json";
    if (options.method && options.method !== "GET" && csrfToken) headers["X-CSRF-Token"] = csrfToken;
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
    const body = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      if (response.status === 401 && url !== "/api/admin/login") showLogin();
      throw new Error(body?.error || "درخواست انجام نشد.");
    }
    return body;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function money(cents) {
    return `$${(cents / 100).toFixed(2)}`;
  }

  function renderOrders(orders) {
    const root = $("#orders");
    root.replaceChildren();
    if (!orders.length) {
      root.append(el("p", "panel muted", "هنوز سفارشی ثبت نشده است."));
      return;
    }
    for (const order of orders) {
      const card = el("article", "order");
      card.dataset.orderId = String(order.id);
      const header = el("div", "order-head");
      const title = document.createElement("div");
      title.append(el("h2", "", `سفارش ${order.reference}`));
      title.append(el("span", "subtle", new Date(order.created_at).toLocaleString("fa-IR")));
      const status = el("span", "status order-status", statusLabels[order.status] || order.status);
      header.append(title, status);
      card.append(header);

      const customer = el("div", "customer");
      customer.append(el("strong", "", order.customer_name));
      const phone = document.createElement("a");
      phone.href = `tel:${order.customer_phone}`;
      phone.textContent = order.customer_phone;
      customer.append(phone, el("span", "", order.delivery_address));
      card.append(customer);

      const list = el("ul", "items");
      for (const item of order.items) {
        const details = item.details ? ` — ${item.details.split(", ").map(translate).join("، ")}` : "";
        list.append(el("li", "", `${item.qty} × ${translate(item.name)}${details} · ${money(item.unitPrice * item.qty)}`));
      }
      card.append(list);
      const summary = el("p", "subtle", `جمع کل: ${money(order.total_cents)}${order.promo_code ? " · کد تخفیف FLAME10" : ""}`);
      card.append(summary);

      const actions = el("div", "order-actions");
      for (const [status, label] of statusActions[order.status] || []) {
        const button = el("button", `button${status === "cancelled" ? " danger" : ""}`, label);
        button.type = "button";
        button.addEventListener("click", () => updateStatus(order.id, status));
        actions.append(button);
      }
      card.append(actions);
      if (order.tracking || ["dispatched", "delivered"].includes(order.status)) {
        const panel = el("div", "admin-tracking");
        panel.dataset.trackingOrderId = String(order.id);
        const host = el("div", "delivery-map-host");
        if (order.tracking) window.DeliveryMap.mount(host, order.tracking);
        panel.append(host);
        panel.append(el("p", "delivery-error", ""));
        panel.lastElementChild.hidden = true;
        card.append(panel);
      }
      root.append(card);
    }
  }

  async function loadOrders() {
    $("#dashboardError").textContent = "";
    try {
      const result = await api("/api/admin/orders");
      renderOrders(result.orders);
    } catch (error) {
      $("#dashboardError").textContent = error.message;
    }
  }

  async function refreshDeliveryTracking() {
    if (deliveryRefreshBusy || dashboard.hidden) return;
    deliveryRefreshBusy = true;
    try {
      const result = await api("/api/admin/tracking", { cache: "no-store" });
      for (const trip of result.trips) {
        const panel = [...document.querySelectorAll("[data-tracking-order-id]")]
          .find(item => item.dataset.trackingOrderId === String(trip.id));
        if (!panel) continue;
        panel.querySelector(".delivery-error").hidden = true;
        window.DeliveryMap.mount(panel.querySelector(".delivery-map-host"), trip.tracking);
        const card = panel.closest(".order");
        const status = card.querySelector(".order-status");
        status.textContent = statusLabels[trip.tracking.status] || trip.tracking.status;
      }
    } catch (error) {
      $("#dashboardError").textContent = `به‌روزرسانی وضعیت پیک انجام نشد: ${error.message}`;
    } finally {
      deliveryRefreshBusy = false;
    }
  }

  function startDeliveryRefresh() {
    if (deliveryRefreshTimer) window.clearInterval(deliveryRefreshTimer);
    deliveryRefreshTimer = window.setInterval(refreshDeliveryTracking, 1000);
    refreshDeliveryTracking();
  }

  async function loadInventory() {
    try {
      const result = await api("/api/inventory");
      const itemNames = {
        "double-smash":"دابل اسمش","green-chile":"گرین چیلی کرانچ","smoky-bbq":"برگر باربیکیو دودی","mushroom-swiss":"برگر قارچ و پنیر سوئیسی","jalapeno-bacon":"برگر بیکن و هالوپینو",
        "hot-honey":"مرغ هات هانی","crispy-chicken":"کلاسیک ترد","crispy-tenders":"استریپس مرغ طلایی","buffalo-chicken":"ساندویچ مرغ بوفالو","grilled-chicken-wrap":"رپ مرغ و سبزیجات",
        "loaded-fries":"سیب‌زمینی دِرتی","truffle-fries":"سیب‌زمینی ترافل","chili-cheese-fries":"سیب‌زمینی چیلی و پنیر","sweet-potato-fries":"سیب‌زمینی شیرین",
        "shake":"میلک‌شیک کرهٔ قهوه‌ای","choco-cookie":"کوکی تابه‌ای","strawberry-shake":"میلک‌شیک توت‌فرنگی","salted-caramel-shake":"میلک‌شیک کارامل نمکی","brownie-sundae":"ساندی براونی گرم",
        "garden-salad":"سالاد باغ","caesar-salad":"کاسه سزار","onion-rings":"حلقه‌های پیاز","mac-cheese":"مک‌اندچیز","fresh-lemonade":"لیموناد تازه","peach-iced-tea":"چای سرد هلو",
        "classic-smash":"اسمش کلاسیک","midday-combo":"پکیج ناهار","your-burger":"برگر سفارشی"
      };
      const ids = [...new Set([...Object.keys(itemNames), ...Object.keys(result.inventory)])];
      $("#inventoryControls").innerHTML = ids.map(id => {
        const row = result.inventory[id] || {available:true,quantity:null};
        return `<div style="display:grid;grid-template-columns:1fr 90px 90px;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.08)"><span>${itemNames[id]||id}</span><label><input type="checkbox" data-inventory-available="${id}" ${row.available?"checked":""}> موجود</label><input type="number" min="0" data-inventory-quantity="${id}" value="${row.quantity??""}" placeholder="نامحدود" title="تعداد باقیمانده"></div>`;
      }).join("");
    } catch (error) { $("#dashboardError").textContent = error.message; }
  }
  $("#inventoryControls").addEventListener("change", async event => {
    const availableInput = event.target.closest("[data-inventory-available]");
    const quantityInput = event.target.closest("[data-inventory-quantity]");
    const id = availableInput?.dataset.inventoryAvailable || quantityInput?.dataset.inventoryQuantity;
    if (!id) return;
    const quantityValue = quantityInput ? quantityInput.value : $("[data-inventory-quantity=\""+id+"\"]").value;
    const availableValue = $("[data-inventory-available=\""+id+"\"]").checked;
    try {
      await api(`/api/admin/inventory/${encodeURIComponent(id)}`,{method:"PUT",body:JSON.stringify({available:availableValue,quantity:quantityValue===""?null:Number(quantityValue)})});
    } catch (error) { $("#dashboardError").textContent=error.message; }
  });

  async function updateStatus(id, status) {
    if (busy) return;
    busy = true;
    $("#dashboardError").textContent = "";
    try {
      await api(`/api/admin/orders/${id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      await loadOrders();
    } catch (error) {
      $("#dashboardError").textContent = error.message;
    } finally {
      busy = false;
    }
  }

  $("#loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    $("#loginError").textContent = "";
    const loginForm = event.currentTarget;
    const form = new FormData(loginForm);
    try {
      const result = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({
          username: form.get("username"),
          password: form.get("password")
        })
      });
      csrfToken = result.csrfToken;
      loginForm.reset();
      showDashboard();
      await loadOrders();
      await loadInventory();
      startDeliveryRefresh();
    } catch (error) {
      $("#loginError").textContent = error.message;
    } finally {
      busy = false;
    }
  });

  $("#refreshButton").addEventListener("click", loadOrders);
  $("#logoutButton").addEventListener("click", async () => {
    try {
      await api("/api/admin/logout", { method: "POST", body: "{}" });
    } catch (error) {
      $("#dashboardError").textContent = error.message;
    } finally {
      showLogin();
    }
  });

  api("/api/admin/session")
    .then(async result => {
      csrfToken = result.csrfToken;
      showDashboard();
      await loadInventory();
      await loadOrders();
      startDeliveryRefresh();
    })
    .catch(showLogin);
})();
