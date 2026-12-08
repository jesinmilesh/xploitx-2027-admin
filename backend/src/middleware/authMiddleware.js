'use strict';

const { COOKIE_NAMES, ROLES } = require('../../../shared/constants');
const { getAllowedOrigins, getApiKey } = require('../config/env');
const { timingSafeEqualStr } = require('../security/crypto');
const { hasPermission, hasAnyRole, normalizeRole } = require('../security/rbac');
const { parseCookies, verifySessionToken, isTokenRevoked } = require('../security/secrets');

function extractToken(req, cookieName) {
    const authHeader = req.headers && req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        return { token: authHeader.slice(7).trim(), source: 'header' };
    }
    const cookies = parseCookies(req);
    if (cookies && cookies[cookieName]) {
        return { token: cookies[cookieName], source: 'cookie' };
    }
    return { token: null, source: null };
}

function validateCookieCsrfOrigin(req, source) {
    if (source !== 'cookie') return true;
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const candidate = origin || (referer ? (() => {
        try { return new URL(referer).origin; } catch { return ''; }
    })() : '');

    if (!candidate) return false;
    if (candidate.startsWith('http://localhost') || candidate.startsWith('http://127.0.0.1')) return true;
    return getAllowedOrigins().includes(candidate);
}

function applyNoCacheHeaders(res) {
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
}

async function verifyAdmin(req, res, next) {
    try {
        const configuredApiKey = getApiKey();
        const headerApiKey = req.headers && (req.headers['x-api-key'] || req.headers['x-token']);
        const { token, source } = extractToken(req, COOKIE_NAMES.ADMIN);

        const providedServiceKey = headerApiKey
            ? String(headerApiKey).trim()
            : (token && configuredApiKey && token.length === configuredApiKey.length ? token : null);

        if (configuredApiKey && providedServiceKey && timingSafeEqualStr(providedServiceKey, configuredApiKey)) {
            req.user = { username: 'API_KEY_SERVICE', role: ROLES.SUPER_ADMIN, scope: 'admin' };
            return next();
        }

        if (!token) {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
        }

        if (!validateCookieCsrfOrigin(req, source)) {
            applyNoCacheHeaders(res);
            return res.status(403).json({ error: 'Forbidden: Cross-site request blocked by CSRF protection.' });
        }

        if (await isTokenRevoked(token)) {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Session invalidated. Please sign in again.' });
        }

        let decoded;
        try {
            decoded = verifySessionToken(token);
        } catch {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Session expired or invalid.' });
        }

        const role = normalizeRole(decoded && decoded.role);
        if (!decoded || !decoded.username || !role || role === ROLES.PARTICIPANT || role === ROLES.ATTENDANCE_MANAGER || decoded.scope !== 'admin') {
            applyNoCacheHeaders(res);
            return res.status(403).json({ error: 'Forbidden: Valid administrative authorization required.' });
        }

        req.user = { ...decoded, role };
        req.authToken = token;
        return next();
    } catch (err) {
        console.error('[verifyAdmin Error]:', err.message);
        return res.status(401).json({ error: 'Authentication verification failed.' });
    }
}

function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !hasAnyRole(req.user.role, allowedRoles)) {
            return res.status(403).json({ error: 'Forbidden: Your account role lacks permission for this action.' });
        }
        return next();
    };
}

function requirePermission(permission) {
    return (req, res, next) => {
        if (!req.user || !hasPermission(req.user.role, permission)) {
            return res.status(403).json({ error: `Forbidden: Missing required privilege (${permission}).` });
        }
        return next();
    };
}

async function resolveAttendanceSession(req) {
    const { token, source } = extractToken(req, COOKIE_NAMES.ATTENDANCE);
    if (!token) return { errorStatus: 401, error: 'Unauthorized: Attendance authentication required.' };
    if (!validateCookieCsrfOrigin(req, source)) {
        return { errorStatus: 403, error: 'Forbidden: Cross-site request blocked by CSRF protection.' };
    }
    if (await isTokenRevoked(token)) {
        return { errorStatus: 401, error: 'Session has been logged out. Please sign in again.' };
    }
    try {
        const decoded = verifySessionToken(token);
        const role = normalizeRole(decoded && decoded.role);
        const allowed = hasAnyRole(role, [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.COORDINATOR, ROLES.ATTENDANCE_MANAGER]);
        if (decoded && decoded.username && allowed && (decoded.scope === 'attendance' || decoded.scope === 'admin')) {
            return { session: { ...decoded, role }, token };
        }
        return { errorStatus: 403, error: 'Forbidden: Insufficient permissions for attendance terminal.' };
    } catch {
        return { errorStatus: 401, error: 'Invalid or expired attendance session.' };
    }
}

async function verifyAttendanceAuth(req, res, next) {
    const result = await resolveAttendanceSession(req);
    if (!result.session) {
        applyNoCacheHeaders(res);
        return res.status(result.errorStatus).json({ error: result.error });
    }
    req.user = result.session;
    req.authToken = result.token;
    return next();
}

async function verifyTeamAuth(req, res, next) {
    try {
        const { token, source } = extractToken(req, COOKIE_NAMES.PORTAL);
        if (!token) {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Authentication required. Please sign in to Team Portal.' });
        }
        if (!validateCookieCsrfOrigin(req, source)) {
            applyNoCacheHeaders(res);
            return res.status(403).json({ error: 'Forbidden: Cross-site request blocked.' });
        }
        if (await isTokenRevoked(token)) {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Session invalidated. Please sign in again.' });
        }

        let payload;
        try {
            payload = verifySessionToken(token);
        } catch {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        }

        if (!payload || payload.type !== 'team_portal' || !payload.team_id || !payload.team_db_id) {
            applyNoCacheHeaders(res);
            return res.status(401).json({ error: 'Invalid Team Portal session.' });
        }

        req.teamUser = payload;
        req.authToken = token;
        return next();
    } catch {
        return res.status(401).json({ error: 'Team authentication failed.' });
    }
}

module.exports = {
    verifyAdmin,
    requireRole,
    requirePermission,
    resolveAttendanceSession,
    verifyAttendanceAuth,
    verifyTeamAuth,
    extractToken
};
