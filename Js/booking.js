/**
 * booking.js — Transportation Booking JA
 * Backend integration layer for the booking form.
 *
 * ═══════════════════════════════════════════════════════════════
 *  EMAILJS QUICK-START  (5 minutes, free)
 * ═══════════════════════════════════════════════════════════════
 *  1. Go to https://www.emailjs.com and create a free account.
 *
 *  2. Add an Email Service:
 *     Dashboard → Email Services → Add New Service
 *     Connect Gmail / Outlook / any SMTP inbox.
 *     Copy the SERVICE ID shown (looks like "service_xxxxxxx").
 *
 *  3. Create Template 1 — Customer Confirmation:
 *     Dashboard → Email Templates → Create New Template
 *     - Name: "Customer Booking Confirmation"
 *     - To email:  {{customer_email}}
 *     - Subject:   Your Booking is Confirmed — {{booking_ref}}
 *     - Body: paste the HTML from email-templates/customer-confirmation.html
 *     Save & copy the TEMPLATE ID (looks like "template_xxxxxxx").
 *
 *  4. Create Template 2 — Admin Notification:
 *     Dashboard → Email Templates → Create New Template
 *     - Name: "New Booking — Admin Alert"
 *     - To email:  {{admin_email}}
 *     - Subject:   New Booking {{booking_ref}} — {{service_type}}
 *     - Body: paste the HTML from email-templates/admin-notification.html
 *     Save & copy the TEMPLATE ID.
 *
 *  5. Get your Public Key:
 *     Dashboard → Account → General → Public Key
 *
 *  6. Paste all four values into CONFIG.emailjs below, then set enabled: true.
 * ═══════════════════════════════════════════════════════════════
 */

const BookingService = (() => {

    // ─────────────────────────────────────────────────────────────
    // CONFIG  — fill these in to go live
    // ─────────────────────────────────────────────────────────────
    const CONFIG = {
        // REST endpoint that accepts POST with booking JSON.
        // null = simulate (logs to console, still shows success UI).
        apiEndpoint: null,
        // Example: 'https://api.transportbookingja.com/bookings'

        // ── EMAILJS ──────────────────────────────────────────────
        // Follow the quick-start guide at the top of this file.
        emailjs: {
            enabled:            false,          // ← change to true once configured
            publicKey:          'YOUR_PUBLIC_KEY',
            serviceId:          'YOUR_SERVICE_ID',
            customerTemplateId: 'YOUR_CUSTOMER_TEMPLATE_ID',
            adminTemplateId:    'YOUR_ADMIN_TEMPLATE_ID',
            adminEmail:         'info@transportbookingja.com',
        },

        // WhatsApp business number (digits only, with country code).
        whatsappNumber: '18761234567',

        // Draft persistence key in localStorage.
        draftKey: 'tbja_booking_draft',

        // Request timeout in ms.
        timeoutMs: 15000,
    };

    // ─────────────────────────────────────────────────────────────
    // SUBMIT BOOKING
    // ─────────────────────────────────────────────────────────────

    /**
     * Main entry point called by the booking page.
     * @param {Object} data  — the booking object assembled by booking.html
     * @returns {Promise<{success: boolean, ref: string, error?: string}>}
     */
    async function submit(data) {
        const ref = _generateRef();
        const payload = _buildPayload(data, ref);

        try {
            if (CONFIG.apiEndpoint) {
                await _postToApi(payload);
            } else {
                // No backend yet — log and simulate success.
                console.info('[BookingService] API endpoint not set. Simulating submission:', payload);
                await _simulateDelay(900);
            }

            // Fire email notifications (non-blocking — failures don't break the flow).
            _sendEmails(payload).catch(err =>
                console.warn('[BookingService] Email notification failed:', err)
            );

            // Clear any saved draft.
            clearDraft();

            return { success: true, ref };

        } catch (err) {
            console.error('[BookingService] Submission error:', err);
            return { success: false, ref: '', error: err.message || 'Submission failed. Please try again.' };
        }
    }

    // ─────────────────────────────────────────────────────────────
    // API CALL
    // ─────────────────────────────────────────────────────────────

    async function _postToApi(payload) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);

        const res = await fetch(CONFIG.apiEndpoint, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(payload),
            signal:  controller.signal,
        });

        clearTimeout(timer);

        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new Error(`Server error ${res.status}: ${body}`);
        }

        return res.json().catch(() => ({}));
    }

    // ─────────────────────────────────────────────────────────────
    // EMAIL NOTIFICATIONS (EmailJS)
    // ─────────────────────────────────────────────────────────────

    let _ejsReady = false; // tracks whether EmailJS SDK is initialised

    async function _sendEmails(payload) {
        if (!CONFIG.emailjs.enabled) return;

        // Lazy-load & initialise EmailJS SDK exactly once.
        if (!_ejsReady) {
            if (!window.emailjs) {
                await _loadScript('https://cdn.jsdelivr.net/npm/@emailjs/browser@4/dist/email.min.js');
            }
            window.emailjs.init({ publicKey: CONFIG.emailjs.publicKey });
            _ejsReady = true;
        }

        // Shared template variables — match the placeholders in both HTML templates.
        const vars = {
            booking_ref:    payload.ref,
            service_type:   payload.serviceLabel,
            pickup:         payload.pickup,
            dropoff:        payload.dropoff,
            date_time:      `${_fmtDate(payload.date)} at ${_fmtTime(payload.time)}`,
            passengers:     String(payload.passengers),
            luggage:        payload.luggage ? `${payload.luggage} piece(s)` : 'None stated',
            vehicle:        payload.vehicleName || '—',
            base_price:     `$${payload.basePriceUSD} USD`,
            return_price:   payload.returnTrip ? `$${payload.returnPriceUSD} USD` : 'N/A',
            service_fee:    `$${payload.serviceFeePriceUSD} USD`,
            total_price:    `$${payload.totalPriceUSD} USD`,
            payment_method: payload.paymentMethod,
            return_trip:    payload.returnTrip ? `Yes — ${_fmtDate(payload.returnDate)}` : 'No',
            flight_number:  payload.flightNumber || 'N/A',
            hotel:          payload.hotel        || 'N/A',
            special_notes:  payload.notes        || 'None',
            customer_name:  payload.customerName,
            customer_email: payload.email,
            customer_phone: payload.phone,
            customer_wa:    payload.whatsapp || payload.phone,
            whatsapp_link:  buildWhatsAppLink(payload),
            year:           new Date().getFullYear().toString(),
        };

        // Send both emails in parallel — one to customer, one to admin.
        await Promise.all([
            window.emailjs.send(
                CONFIG.emailjs.serviceId,
                CONFIG.emailjs.customerTemplateId,
                { ...vars, to_name: payload.customerName, to_email: payload.email }
            ),
            window.emailjs.send(
                CONFIG.emailjs.serviceId,
                CONFIG.emailjs.adminTemplateId,
                { ...vars, to_name: 'TransportJA Team', admin_email: CONFIG.emailjs.adminEmail }
            ),
        ]);
    }

    // Formatted date helper used in emails (mirrors booking.html fmtDate).
    function _fmtDate(d) {
        if (!d) return '—';
        const [y, m, day] = d.split('-');
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return `${parseInt(day)} ${months[parseInt(m) - 1]} ${y}`;
    }

    function _fmtTime(t) {
        if (!t) return '—';
        const [h, m] = t.split(':');
        const hr = parseInt(h);
        return `${hr > 12 ? hr - 12 : hr || 12}:${m} ${hr >= 12 ? 'PM' : 'AM'}`;
    }

    // ─────────────────────────────────────────────────────────────
    // WHATSAPP
    // ─────────────────────────────────────────────────────────────

    /**
     * Builds a pre-filled WhatsApp URL the customer can tap to message you.
     * @param {Object} payload
     * @returns {string}
     */
    function buildWhatsAppLink(payload) {
        const msg = [
            `*New Booking — ${payload.ref}*`,
            `Service: ${payload.serviceLabel}`,
            `From: ${payload.pickup}`,
            `To: ${payload.dropoff}`,
            `Date/Time: ${payload.date} at ${payload.time}`,
            `Passengers: ${payload.passengers}`,
            `Vehicle: ${payload.vehicleName}`,
            `Name: ${payload.customerName}`,
            `Phone: ${payload.phone}`,
            payload.notes ? `Notes: ${payload.notes}` : '',
        ].filter(Boolean).join('\n');

        return `https://wa.me/${CONFIG.whatsappNumber}?text=${encodeURIComponent(msg)}`;
    }

    // ─────────────────────────────────────────────────────────────
    // DRAFT  (localStorage)
    // ─────────────────────────────────────────────────────────────

    function saveDraft(data) {
        try {
            localStorage.setItem(CONFIG.draftKey, JSON.stringify({ data, savedAt: Date.now() }));
        } catch { /* storage full or private mode */ }
    }

    function loadDraft() {
        try {
            const raw = localStorage.getItem(CONFIG.draftKey);
            if (!raw) return null;
            const { data, savedAt } = JSON.parse(raw);
            // Discard drafts older than 48 hours.
            if (Date.now() - savedAt > 48 * 60 * 60 * 1000) { clearDraft(); return null; }
            return data;
        } catch { return null; }
    }

    function clearDraft() {
        try { localStorage.removeItem(CONFIG.draftKey); } catch { /* ignore */ }
    }

    // ─────────────────────────────────────────────────────────────
    // UI HELPERS  (called from booking.html)
    // ─────────────────────────────────────────────────────────────

    /**
     * Show a loading spinner on a button and disable it.
     * Returns a restore function.
     */
    function setButtonLoading(btnEl, loadingText = 'Processing…') {
        const original = btnEl.innerHTML;
        btnEl.disabled = true;
        btnEl.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${loadingText}`;
        return () => {
            btnEl.disabled = false;
            btnEl.innerHTML = original;
        };
    }

    /**
     * Show a dismissible error banner inside a container element.
     */
    function showError(containerEl, message) {
        const existing = containerEl.querySelector('.bk-error-banner');
        if (existing) existing.remove();

        const banner = document.createElement('div');
        banner.className = 'bk-error-banner';
        banner.style.cssText = `
            background: #fff0f0; border: 1.5px solid #DC3545; border-radius: 10px;
            padding: 14px 16px; margin-bottom: 16px;
            display: flex; align-items: flex-start; gap: 10px;
            font-size: 14px; color: #DC3545; animation: fadeIn .3s ease;
        `;
        banner.innerHTML = `
            <i class="fas fa-exclamation-circle" style="margin-top:2px;flex-shrink:0"></i>
            <span>${message}</span>
            <button onclick="this.closest('.bk-error-banner').remove()"
                style="margin-left:auto;background:none;border:none;cursor:pointer;color:#DC3545;font-size:16px;line-height:1">
                &times;
            </button>`;
        containerEl.prepend(banner);
        containerEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // ─────────────────────────────────────────────────────────────
    // PRIVATE HELPERS
    // ─────────────────────────────────────────────────────────────

    function _buildPayload(data, ref) {
        const SERVICE_LABELS = {
            transfer: 'Airport Transfer', charter: 'Private Charter',
            tour: 'Island Tour', corporate: 'Corporate Transport',
            event: 'Event / Wedding', group: 'Group Shuttle',
        };
        const base   = data.vehicle?.basePrice ?? 0;
        const ret    = data.returnTrip ? Math.round(base * 0.9) : 0;
        const fee    = Math.round((base + ret) * 0.05);
        const total  = base + ret + fee;

        return {
            ref,
            submittedAt:   new Date().toISOString(),
            serviceType:   data.service,
            serviceLabel:  SERVICE_LABELS[data.service] || data.service,
            pickup:        data.pickup,
            dropoff:       data.dropoff,
            date:          data.date,
            time:          data.time,
            passengers:    data.passengers,
            luggage:       data.luggage,
            flightNumber:  data.flightNum || null,
            returnTrip:    data.returnTrip,
            returnDate:    data.returnDate || null,
            returnTime:    data.returnTime || null,
            vehicleId:     data.vehicle?.id    || null,
            vehicleName:   data.vehicle?.name  || null,
            basePriceUSD:  base,
            returnPriceUSD: ret,
            serviceFeePriceUSD: fee,
            totalPriceUSD: total,
            paymentMethod: data.payMethod,
            customerName:  `${data.firstName} ${data.lastName}`.trim(),
            firstName:     data.firstName,
            lastName:      data.lastName,
            email:         data.email,
            phone:         data.phone,
            whatsapp:      data.whatsapp || data.phone,
            hotel:         data.hotel    || null,
            notes:         data.notes    || null,
        };
    }

    function _generateRef() {
        return 'TBJA-' + Math.floor(10000 + Math.random() * 90000);
    }

    function _simulateDelay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function _loadScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src; s.onload = resolve; s.onerror = reject;
            document.head.appendChild(s);
        });
    }

    // ─────────────────────────────────────────────────────────────
    // PUBLIC API
    // ─────────────────────────────────────────────────────────────
    return { submit, saveDraft, loadDraft, clearDraft, buildWhatsAppLink, setButtonLoading, showError, CONFIG };

})();
