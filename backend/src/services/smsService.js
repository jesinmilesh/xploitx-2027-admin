'use strict';

/**
 * SMS delivery service using real external providers (MSG91, Fast2SMS, Twilio).
 * Never fakes or simulates success when SMS credentials are absent.
 */
async function sendSMS({ to, message, otp }) {
    const cleanPhone = String(to || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
        return { success: false, delivered: false, configured: true, error: 'Invalid 10-digit Indian phone number.' };
    }

    const msg91Key = (process.env.MSG91_AUTH_KEY || '').trim();
    const msg91TemplateId = (process.env.MSG91_TEMPLATE_ID || '').trim();
    const fast2smsKey = (process.env.FAST2SMS_API_KEY || '').trim();
    const twilioSid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
    const twilioAuth = (process.env.TWILIO_AUTH_TOKEN || '').trim();
    const twilioFrom = (process.env.TWILIO_FROM_NUMBER || process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM || '').trim();

    const smsContent = message || `Your XPLOITX 2027 verification code is: ${otp}. Valid for 10 minutes.`;

    if (msg91Key && msg91TemplateId) {
        try {
            const res = await fetch('https://control.msg91.com/api/v5/otp', {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
                headers: {
                    'accept': 'application/json',
                    'content-type': 'application/json',
                    'authkey': msg91Key
                },
                body: JSON.stringify({
                    template_id: msg91TemplateId,
                    mobile: `91${cleanPhone}`,
                    otp: String(otp || '')
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.type === 'success') {
                return { success: true, delivered: true, provider: 'MSG91' };
            }
            console.warn('[SMS Service] MSG91 failure status:', res.status);
        } catch (err) {
            console.warn('[SMS Service] MSG91 exception:', err.message);
        }
    }

    if (fast2smsKey) {
        try {
            const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
                headers: {
                    'authorization': fast2smsKey,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    route: 'q',
                    message: smsContent,
                    language: 'english',
                    flash: 0,
                    numbers: cleanPhone
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && (data.return === true || data.status_code === 200)) {
                return { success: true, delivered: true, provider: 'Fast2SMS' };
            }
            console.warn('[SMS Service] Fast2SMS failure status:', res.status);
        } catch (err) {
            console.warn('[SMS Service] Fast2SMS exception:', err.message);
        }
    }

    if (twilioSid && twilioAuth && twilioFrom) {
        try {
            const authHeader = 'Basic ' + Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64');
            const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
                method: 'POST',
                signal: AbortSignal.timeout(10000),
                headers: {
                    'Authorization': authHeader,
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: new URLSearchParams({
                    To: `+91${cleanPhone}`,
                    From: twilioFrom,
                    Body: smsContent
                }).toString()
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.sid) {
                return { success: true, delivered: true, provider: 'Twilio', sid: data.sid };
            }
            console.warn('[SMS Service] Twilio failure status:', res.status);
        } catch (err) {
            console.warn('[SMS Service] Twilio exception:', err.message);
        }
    }

    return {
        success: false,
        delivered: false,
        configured: false,
        error: 'SMS delivery provider is not configured on the server.'
    };
}

module.exports = {
    sendSMS
};
