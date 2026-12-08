'use strict';

/**
 * Shared authoritative domain constants for XPLOITX International 2027.
 * Used across backend services/validators and kept consistent with frontend rules.
 */

const EVENT_INFO = Object.freeze({
    NAME: 'XPLOITX INTERNATIONAL 2027',
    SHORT_NAME: 'XPLOITX 2027',
    HOST_INSTITUTION: 'Prathyusha Engineering College (Autonomous)',
    DEPARTMENT: 'Department of Cyber Security',
    DATES_DISPLAY: '10 - 11 February 2027',
    DURATION_HOURS: 24,
    FORMAT: 'Hybrid (24-Hour On-Campus National + Online International)',
    TERMS_VERSION: 'v2027.1',
    TECH_POLICY_VERSION: 'v2027.1',
    DEFAULT_APP_URL: 'https://xploitx-2027-sepia.vercel.app'
});

const TEAM_LIMITS = Object.freeze({
    MIN_MEMBERS: 1,
    MAX_MEMBERS: 4,
    MIN_AGE: 15,
    MAX_AGE: 65
});

const NATIONAL_PACKAGE_PRICING = Object.freeze({
    1: 150,
    2: 300,
    3: 450,
    4: 600
});

const PAYMENT_STATUS = Object.freeze({
    PENDING: 0,
    VERIFIED: 1,
    REJECTED: -1
});

const OD_STATUS = Object.freeze({
    PENDING: 'PENDING',
    APPROVED: 'APPROVED',
    REJECTED: 'REJECTED',
    REVOKED: 'REVOKED'
});

const ROLES = Object.freeze({
    SUPER_ADMIN: 'super_admin',
    ADMIN: 'admin',
    COORDINATOR: 'coordinator',
    REGISTRATION_MANAGER: 'registration_manager',
    ATTENDANCE_MANAGER: 'attendance_manager',
    PARTICIPANT: 'participant'
});

const ROLE_PERMISSIONS = Object.freeze({
    [ROLES.SUPER_ADMIN]: ['*'],
    [ROLES.ADMIN]: [
        'teams:read', 'teams:update',
        'payments:verify', 'payments:reject', 'payments:restore',
        'od:read', 'od:approve', 'od:reject', 'od:revoke', 'od:download',
        'change_requests:review',
        'comms:read', 'comms:send', 'announcements:publish',
        'attendance:read', 'attendance:write',
        'logs:read', 'uploads:read'
    ],
    [ROLES.COORDINATOR]: [
        'teams:read',
        'od:read', 'od:approve', 'od:reject', 'od:revoke', 'od:download',
        'change_requests:review',
        'comms:read', 'comms:send', 'announcements:publish',
        'attendance:read', 'logs:read', 'uploads:read'
    ],
    [ROLES.REGISTRATION_MANAGER]: [
        'teams:read', 'teams:update',
        'payments:verify', 'payments:reject', 'payments:restore',
        'od:read', 'change_requests:review',
        'comms:read', 'comms:send',
        'uploads:read'
    ],
    [ROLES.ATTENDANCE_MANAGER]: [
        'attendance:read', 'attendance:write', 'teams:read_summary'
    ],
    [ROLES.PARTICIPANT]: [
        'portal:self_read', 'portal:self_request', 'portal:od_request', 'portal:od_download', 'portal:messages'
    ]
});

const ALLOWED_PROOF_MIME_TYPES = Object.freeze([
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf'
]);

const ALLOWED_PROOF_EXTENSIONS = Object.freeze(['.png', '.jpg', '.jpeg', '.webp', '.pdf']);

const COOKIE_NAMES = Object.freeze({
    ADMIN: 'xploitx_admin_session',
    PORTAL: 'xploitx_portal_session',
    ATTENDANCE: 'xploitx_attendance_session'
});

module.exports = {
    EVENT_INFO,
    TEAM_LIMITS,
    NATIONAL_PACKAGE_PRICING,
    PAYMENT_STATUS,
    OD_STATUS,
    ROLES,
    ROLE_PERMISSIONS,
    ALLOWED_PROOF_MIME_TYPES,
    ALLOWED_PROOF_EXTENSIONS,
    COOKIE_NAMES
};
