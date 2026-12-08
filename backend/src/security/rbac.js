'use strict';

const { ROLES, ROLE_PERMISSIONS } = require('../../../shared/constants');

function normalizeRole(role) {
    if (!role) return null;
    const lower = String(role).trim().toLowerCase();
    if (lower === 'attendance_operative') return ROLES.ATTENDANCE_MANAGER;
    if (Object.values(ROLES).includes(lower)) return lower;
    return null;
}

function getPermissionsForRole(role) {
    const normalized = normalizeRole(role);
    if (!normalized) return [];
    return ROLE_PERMISSIONS[normalized] || [];
}

function hasPermission(role, permission) {
    const perms = getPermissionsForRole(role);
    return perms.includes('*') || perms.includes(permission);
}

function hasAnyRole(role, allowedRoles = []) {
    const normalized = normalizeRole(role);
    if (!normalized) return false;
    if (normalized === ROLES.SUPER_ADMIN) return true;
    return allowedRoles.map(normalizeRole).includes(normalized);
}

module.exports = {
    ROLES,
    normalizeRole,
    getPermissionsForRole,
    hasPermission,
    hasAnyRole
};
