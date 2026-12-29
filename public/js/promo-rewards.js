(function initBeefWirePromoAndRewards() {
  if (document.getElementById("bw-promo-rewards-modal")) return;

  const style = document.createElement("style");
  style.textContent = `
    #bw-promo-rewards-modal {
      position: fixed; inset: 0; z-index: 10050; display: none;
      background: rgba(5, 5, 10, 0.88); backdrop-filter: blur(16px);
      align-items: center; justify-content: center; padding: 14px;
      font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    #bw-promo-rewards-modal.open { display: flex; }
    .bw-pr-card {
      width: 100%; max-width: 680px; max-height: 90vh; overflow-y: auto;
      background: #0d0e16; color: #f8fafc; border-radius: 20px;
      border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 24px 64px rgba(0,0,0,0.7);
    }
    .bw-pr-head {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 16px 20px; border-bottom: 1px solid rgba(255,255,255,0.1);
      background: linear-gradient(90deg, rgba(225,29,72,0.22), rgba(245,158,11,0.14));
    }
    .bw-pr-tabs {
      display: flex; gap: 6px; padding: 12px 18px; flex-wrap: wrap;
      border-bottom: 1px solid rgba(255,255,255,0.08); background: rgba(0,0,0,0.25);
    }
    .bw-pr-tab {
      padding: 7px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.14);
      background: rgba(255,255,255,0.05); color: #cbd5e1; font-size: 12px; font-weight: 700; cursor: pointer;
    }
    .bw-pr-tab.active { background: linear-gradient(135deg,#e11d48,#f59e0b); color: #fff; border-color: transparent; }
    .bw-pr-body { padding: 18px 20px; }
    .bw-pr-offer {
      padding: 14px; border-radius: 14px; background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.09); margin-bottom: 12px;
    }
    .bw-pr-offer h4 { margin: 0 0 4px; font-size: 14.5px; color: #fff; }
    .bw-pr-offer p { margin: 0 0 10px; font-size: 12.5px; color: #94a3b8; line-height: 1.45; }
    .bw-pr-form { display: grid; gap: 10px; }
    .bw-pr-row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 520px) { .bw-pr-row2 { grid-template-columns: 1fr; } }
    .bw-pr-form input, .bw-pr-form select, .bw-pr-form textarea {
      width: 100%; padding: 10px 12px; border-radius: 10px;
      border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06);
      color: #fff; font-family: inherit; font-size: 13px; outline: none;
    }
    .bw-pr-form select option { background: #12131c; color: #fff; }
    .bw-pr-btn {
      padding: 11px 16px; border-radius: 10px; border: none; cursor: pointer;
      background: linear-gradient(135deg,#e11d48,#f59e0b); color: #fff;
      font-family: inherit; font-size: 13px; font-weight: 800;
    }
    .bw-pr-msg { font-size: 12.5px; margin-top: 6px; color: #4ade80; font-weight: 600; }
    .bw-pwa-tip {
      position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%); z-index: 9900;
      background: rgba(13,14,22,0.95); border: 1px solid rgba(245,158,11,0.45);
      color: #fff; padding: 10px 16px; border-radius: 999px; font-size: 12px; font-weight: 700;
      display: flex; align-items: center; gap: 10px; box-shadow: 0 10px 30px rgba(0,0,0,0.55);
    }
  `;
  document.head.appendChild(style);

  const modal = document.createElement("div");
  modal.id = "bw-promo-rewards-modal";
  modal.innerHTML = `
    <div class="bw-pr-card">
      <div class="bw-pr-head">
        <div>
          <div style="font-weight:800;font-size:15px;">💎 BEEF WIRE PROMO, VIP & GLOBAL REWARDS</div>
          <div style="font-size:11px;color:#fbbf24;font-weight:700;">10–20% OF SALES GO BACK TO WEEKLY LISTENER GIVEAWAYS WORLDWIDE 🌍</div>
        </div>
        <button id="bw-pr-close" style="background:rgba(255,255,255,0.1);border:none;color:#fff;width:30px;height:30px;border-radius:50%;cursor:pointer;font-weight:800;">✕</button>
      </div>
      <div class="bw-pr-tabs" id="bw-pr-tabs">
        <button class="bw-pr-tab active" data-tab="payout">🌍 Win & Get Paid</button>
        <button class="bw-pr-tab" data-tab="artist">🎤 Artist Promo ($5/$15)</button>
        <button class="bw-pr-tab" data-tab="shoutout">📢 Radio Shoutout ($2)</button>
        <button class="bw-pr-tab" data-tab="vip">👑 VIP Badge ($5)</button>
      </div>
      <div class="bw-pr-body" id="bw-pr-body"></div>
    </div>
  `;
  document.body.appendChild(modal);

  let activeTab = "payout";
  let giveawayInfo = { totalEntrants: 0 };

  window.openBeefWireRewards = function(tab = "payout") {
    activeTab = tab;
    modal.classList.add("open");
    modal.querySelectorAll(".bw-pr-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === activeTab));
    fetch("/api/rewards/giveaway").then(r => r.json()).then(d => { if (d.ok) giveawayInfo = d; render(); }).catch(() => render());
  };

  modal.querySelector("#bw-pr-close").onclick = () => modal.classList.remove("open");
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("open"); });
  modal.querySelectorAll(".bw-pr-tab").forEach(b => {
    b.onclick = () => {
      activeTab = b.dataset.tab;
      modal.querySelectorAll(".bw-pr-tab").forEach(x => x.classList.toggle("active", x.dataset.tab === activeTab));
      render();
    };
  });

  function render() {
    const body = document.getElementById("bw-pr-body");
    if (activeTab === "payout") {
      body.innerHTML = `
        <div class="bw-pr-offer">
          <h4>🎁 Free Weekly Listener & Visitor Give-Back (${giveawayInfo.totalEntrants || 0} Entrants)</h4>
          <p>We give back <strong>10–20% of weekly sales</strong> to active listeners, voters & visitors — <strong>worldwide</strong>! Save your global payout info below to enter automatically.</p>
        </div>
        <form class="bw-pr-form" id="bw-payout-form">
          <div class="bw-pr-row2">
            <input id="po-handle" placeholder="Your Name / Handle *" required />
            <input id="po-email" type="email" placeholder="Contact Email (for winner notice)" />
          </div>
          <div class="bw-pr-row2">
            <select id="po-country">
              <option value="United States">🇺🇸 United States</option>
              <option value="Brazil">🇧🇷 Brazil</option>
              <option value="Japan">🇯🇵 Japan</option>
              <option value="United Kingdom">🇬🇧 United Kingdom</option>
              <option value="Canada">🇨🇦 Canada</option>
              <option value="Germany">🇩🇪 Germany</option>
              <option value="France">🇫🇷 France</option>
              <option value="Mexico">🇲🇽 Mexico</option>
              <option value="Nigeria">🇳🇬 Nigeria</option>
              <option value="South Africa">🇿🇦 South Africa</option>
              <option value="Other International">🌍 Other Country</option>
            </select>
            <select id="po-currency">
              <option value="USD">USD ($)</option>
              <option value="BRL">BRL (R$ — Brazil)</option>
              <option value="JPY">JPY (¥ — Japan)</option>
              <option value="GBP">GBP (£ — UK)</option>
              <option value="EUR">EUR (€ — Europe)</option>
              <option value="CAD">CAD ($ — Canada)</option>
              <option value="MXN">MXN ($ — Mexico)</option>
              <option value="NGN">NGN (₦ — Nigeria)</option>
              <option value="ZAR">ZAR (R — South Africa)</option>
            </select>
          </div>
          <select id="po-method">
            <option value="paypal">PayPal (Global — 200+ Countries)</option>
            <option value="wise">Wise (Global — Low International Fees)</option>
            <option value="pix">Pix Key (Brazil 🇧🇷)</option>
            <option value="paypay">PayPay ID (Japan 🇯🇵)</option>
            <option value="cashapp">CashApp $Cashtag (US 🇺🇸)</option>
            <option value="venmo">Venmo @Handle (US 🇺🇸)</option>
            <option value="usdc">Crypto — USDC / USDT Wallet (Global 🌍)</option>
          </select>
          <input id="po-dest" placeholder="Payout Destination (PayPal email, Pix key, @wisetag, $cashtag, or wallet) *" required />
          <button class="bw-pr-btn" type="submit">🌍 Save Global Payout Info & Enter Giveaway</button>
          <div class="bw-pr-msg" id="po-msg"></div>
        </form>
      `;
      document.getElementById("bw-payout-form").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch("/api/rewards/payout-profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            handle: document.getElementById("po-handle").value,
            email: document.getElementById("po-email").value,
            country: document.getElementById("po-country").value,
            currency: document.getElementById("po-currency").value,
            method: document.getElementById("po-method").value,
            payoutHandle: document.getElementById("po-dest").value
          })
        }).then(r => r.json());
        document.getElementById("po-msg").textContent = res.ok
          ? `✅ Saved! You're entered in this week's Global Give-Back (${res.totalGiveawayEntrants} total entrants).`
          : `⚠️ ${res.error || "Could not save."}`;
      };
    } else if (activeTab === "artist") {
      body.innerHTML = `
        <div class="bw-pr-offer">
          <h4>🔥 $5 Fast-Track Indie Spin • $15 7-Day Featured Spotlight</h4>
          <p>Skip the free queue! Get guaranteed rotation on <strong>BEEF WIRE FM + On-Demand Music Hub</strong> plus a custom Atlanta "NOW SPINNING" share graphic.</p>
        </div>
        <form class="bw-pr-form" id="bw-art-form">
          <select id="art-tier">
            <option value="spin_5">$5 — Fast-Track Indie Spin + Now Spinning Graphic</option>
            <option value="spotlight_15">$15 — 7-Day Featured Spotlight + IG/FB Story Shoutout</option>
          </select>
          <input id="art-handle" placeholder="Artist Name *" required />
          <input id="art-email" type="email" placeholder="Your Email (for graphic & confirmation) *" required />
          <input id="art-details" placeholder="Track Title + YouTube Link *" required />
          <button class="bw-pr-btn" type="submit">🚀 Reserve Artist Promo Slot</button>
          <div class="bw-pr-msg" id="art-msg"></div>
        </form>
      `;
      bindOrderForm("bw-art-form", () => ({
        itemId: document.getElementById("art-tier").value,
        handle: document.getElementById("art-handle").value,
        email: document.getElementById("art-email").value,
        details: document.getElementById("art-details").value
      }), "art-msg");
    } else if (activeTab === "shoutout") {
      body.innerHTML = `
        <div class="bw-pr-offer">
          <h4>📢 $2 Gold Live Radio Shoutout</h4>
          <p>Drop a highlighted <strong>Gold Shoutout</strong> in BEEF WIRE Live FM Chat (rep your city, IG, or brand) and bump your song request!</p>
        </div>
        <form class="bw-pr-form" id="bw-sh-form">
          <input id="sh-handle" placeholder="Your Name / Handle *" required />
          <input id="sh-email" type="email" placeholder="Your Email" />
          <textarea id="sh-details" rows="3" placeholder="Your Gold Shoutout message + optional song request *" required></textarea>
          <button class="bw-pr-btn" type="submit">✨ Send $2 Gold Shoutout</button>
          <div class="bw-pr-msg" id="sh-msg"></div>
        </form>
      `;
      bindOrderForm("bw-sh-form", () => ({
        itemId: "shoutout_2",
        handle: document.getElementById("sh-handle").value,
        email: document.getElementById("sh-email").value,
        details: document.getElementById("sh-details").value
      }), "sh-msg");
    } else if (activeTab === "vip") {
      body.innerHTML = `
        <div class="bw-pr-offer">
          <h4>👑 $5 VIP Wire Insider Pass</h4>
          <p>Unlock a <strong>Gold Crown Badge</strong> in chat & comments, <strong>2x Wire Cred XP</strong>, and priority entry in weekly global giveaways.</p>
        </div>
        <form class="bw-pr-form" id="bw-vip-form">
          <input id="vip-handle" placeholder="Your Username / Handle *" required />
          <input id="vip-email" type="email" placeholder="Your Email *" required />
          <button class="bw-pr-btn" type="submit">👑 Unlock $5 VIP Pass</button>
          <div class="bw-pr-msg" id="vip-msg"></div>
        </form>
      `;
      bindOrderForm("bw-vip-form", () => ({
        itemId: "vip_5",
        handle: document.getElementById("vip-handle").value,
        email: document.getElementById("vip-email").value,
        details: "VIP Wire Insider Pass"
      }), "vip-msg");
    }
  }

  function bindOrderForm(formId, getPayload, msgId) {
    document.getElementById(formId).onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch("/api/promo/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(getPayload())
      }).then(r => r.json());
      const el = document.getElementById(msgId);
      if (res.ok) {
        if (res.checkoutUrl) {
          el.innerHTML = `✅ Order saved! <a href="${res.checkoutUrl}" target="_blank" style="color:#fbbf24;text-decoration:underline;">Complete Secure Checkout →</a>`;
        } else {
          el.textContent = `✅ Request #${res.order.id.slice(-6)} saved! We'll email your payment link & confirm shortly.`;
        }
        e.target.reset();
      } else {
        el.textContent = `⚠️ ${res.error || "Order failed."}`;
      }
    };
  }

  // Inject 💎 Promo & Win button into header of index.html or radio.html
  function injectTrigger() {
    const target = document.getElementById("header-radio-btn")?.parentElement
      || document.querySelector(".wall-actions")
      || document.querySelector(".topbar-right");
    if (!target || document.getElementById("bw-promo-rewards-btn")) return;
    const btn = document.createElement("button");
    btn.id = "bw-promo-rewards-btn";
    btn.type = "button";
    btn.className = target.classList.contains("wall-actions") || target.classList.contains("topbar-right") ? "pill-link" : "btn font-mono slim-btn";
    btn.style.cssText = "background:linear-gradient(135deg,#f59e0b,#e11d48);color:#fff;border:none;font-weight:800;cursor:pointer;";
    btn.textContent = "💎 Win / Promo";
    btn.onclick = () => window.openBeefWireRewards("payout");
    target.appendChild(btn);
  }
  injectTrigger();

  // Subtle Add-to-Home-Screen tip on /radio (dismissible)
  if (location.pathname.startsWith("/radio") && !localStorage.getItem("bw_pwa_dismissed")) {
    setTimeout(() => {
      if (document.getElementById("bw-pwa-tip")) return;
      const tip = document.createElement("div");
      tip.id = "bw-pwa-tip";
      tip.className = "bw-pwa-tip";
      tip.innerHTML = `<span>📲 Tip: Add <strong>BEEF WIRE FM</strong> to your Home Screen for 1-tap 24/7 radio!</span><button style="background:none;border:none;color:#fbbf24;cursor:pointer;font-weight:800;" id="bw-pwa-x">✕</button>`;
      document.body.appendChild(tip);
      document.getElementById("bw-pwa-x").onclick = () => { localStorage.setItem("bw_pwa_dismissed", "1"); tip.remove(); };
    }, 8000);
  }
})();
