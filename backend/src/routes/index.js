'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

const { createProofUploader } = require('../security/uploadSecurity');
const {
    verifyAdmin,
    requireRole,
    requirePermission,
    verifyAttendanceAuth,
    verifyTeamAuth
} = require('../middleware/authMiddleware');
const {
    adminLoginLimiter,
    attendanceLoginLimiter,
    otpRequestLimiter,
    otpVerifyLimiter,
    registrationLimiter,
    portalLoginLimiter,
    portalRequestLimiter,
    qrRateLimiter
} = require('../middleware/rateLimiters');
const { ROLES } = require('../../../shared/constants');

const healthController = require('../controllers/healthController');
const otpController = require('../controllers/otpController');
const registrationController = require('../controllers/registrationController');
const portalController = require('../controllers/portalController');
const odController = require('../controllers/odController');
const adminController = require('../controllers/adminController');
const attendanceController = require('../controllers/attendanceController');
const uploadController = require('../controllers/uploadController');

const upload = createProofUploader();
const FRONTEND_DIR = path.resolve(__dirname, '../../../frontend');

function sendPageFile(res, relPath) {
    const target = path.join(FRONTEND_DIR, relPath);
    if (fs.existsSync(target)) {
        return res.sendFile(target);
    }
    return res.status(404).send('Page not found.');
}

function createRouter() {
    const router = express.Router();

    // ==========================================
    // FRONTEND CLEAN URLS & DOCUMENT VERIFICATION
    // ==========================================
    router.get(['/', '/index', '/index.html', '/home'], (req, res) => sendPageFile(res, 'index.html'));
    router.get(['/robots.txt'], (req, res) => sendPageFile(res, 'robots.txt'));
    router.get(['/sitemap.xml'], (req, res) => sendPageFile(res, 'sitemap.xml'));
    router.get(['/google055d25ee15558478', '/google055d25ee15558478.html'], (req, res) => sendPageFile(res, 'google055d25ee15558478.html'));

    const pageMappings = [
        [['/portal', '/portal.html'], 'pages/portal.html'],
        [['/register', '/register.html'], 'pages/register.html'],
        [['/register-international', '/register-international.html'], 'pages/register-international.html'],
        [['/register-national', '/register-national.html'], 'pages/register-national.html'],
        [['/about', '/about.html'], 'pages/about.html'],
        [['/challenges', '/challenges.html'], 'pages/challenges.html'],
        [['/schedule', '/schedule.html'], 'pages/schedule.html'],
        [['/rules', '/rules.html', '/rulebook'], 'pages/rules.html'],
        [['/leaderboard', '/leaderboard.html'], 'pages/leaderboard.html'],
        [['/gallery', '/gallery.html'], 'pages/gallery.html'],
        [['/prizes', '/prizes.html'], 'pages/prizes.html'],
        [['/faq', '/faq.html'], 'pages/faq.html']
    ];
    for (const [routes, relPath] of pageMappings) {
        router.get(routes, (req, res) => sendPageFile(res, relPath));
    }

    // Public OD verification view (QR scan target)
    router.get('/verify-od/:referenceId', odController.verifyOdHtmlPage);
    router.get('/api/verify/od/:referenceId', odController.verifyOdJsonEndpoint);

    // Legacy core script paths redirected safely to frontend canonical JS
    router.get('/api/core/system.js', (req, res) => sendPageFile(res, 'js/script.js'));
    router.get('/api/core/registration.js', (req, res) => sendPageFile(res, 'js/register.js'));

    // Protected payment proof downloads (no static /uploads exposure)
    router.get('/uploads/:filename', uploadController.getProtectedUpload);
    router.get('/api/admin/payment-proof/:teamId', verifyAdmin, requirePermission('uploads:read'), uploadController.getAdminTeamPaymentProof);

    // ==========================================
    // HEALTH & REGISTRATION CAPABILITIES / CONFIG
    // ==========================================
    router.get('/api/health', healthController.getHealth);
    router.get('/api/visitors/count', healthController.getVisitorCount);
    router.post('/api/visitors/hit', qrRateLimiter, healthController.recordVisitorHit);
    router.get('/api/qr', qrRateLimiter, registrationController.generateQrEndpoint);
    router.get('/api/registration/pricing-config', registrationController.getPricingConfig);
    router.get('/api/registration/terms', registrationController.getRegistrationTerms);

    router.post('/api/registration/draft', otpRequestLimiter, registrationController.saveDraftHandler);
    router.get('/api/registration/draft/:token', registrationController.getDraftHandler);
    router.delete('/api/registration/draft/:token', registrationController.deleteDraftHandler);

    router.post('/api/international/interest', registrationLimiter, registrationController.registerInternationalInterest);

    // ==========================================
    // OTP, CAPTCHA & REGISTRATION WIZARD
    // ==========================================
    router.get('/api/auth/check-email', otpRequestLimiter, otpController.checkEmailAvailability);
    router.get('/api/auth/check-phone', otpRequestLimiter, otpController.checkPhoneAvailability);
    router.get('/api/auth/captcha-challenge', otpController.getCaptchaChallenge);

    router.post(['/api/auth/send-verification-otp', '/api/auth/send-otp'], otpRequestLimiter, otpController.sendVerificationOtp);
    router.post(['/api/auth/verify-email-otp', '/api/auth/verify-otp'], otpVerifyLimiter, otpController.verifyEmailOtpHandler);
    router.post('/api/auth/send-phone-otp', otpRequestLimiter, otpController.sendPhoneOtpHandler);
    router.post('/api/auth/verify-phone-otp', otpVerifyLimiter, otpController.verifyPhoneOtpHandler);

    router.post(
        '/api/auth/register-with-payment',
        registrationLimiter,
        upload.single('paymentProof'),
        registrationController.registerWithPayment
    );
    router.post(
        '/api/payment/upload',
        registrationLimiter,
        verifyTeamAuth,
        upload.single('paymentProof'),
        registrationController.uploadTeamPaymentProof
    );

    // ==========================================
    // PARTICIPANT TEAM PORTAL API
    // ==========================================
    router.post('/api/portal/request-otp', otpRequestLimiter, portalController.requestPortalOtp);
    router.post('/api/portal/login', portalLoginLimiter, portalController.portalLogin);
    router.post('/api/portal/logout', verifyTeamAuth, portalController.portalLogout);
    router.get('/api/portal/team', verifyTeamAuth, portalController.getPortalTeamDashboard);
    router.post('/api/portal/notifications/mark-read', verifyTeamAuth, portalController.markPortalNotificationsRead);
    router.post('/api/portal/change-requests', verifyTeamAuth, portalRequestLimiter, portalController.submitChangeRequest);
    router.get('/api/portal/messages', verifyTeamAuth, portalController.getPortalMessages);
    router.post('/api/portal/messages', verifyTeamAuth, portalRequestLimiter, portalController.postPortalMessage);
    router.post('/api/portal/messages/mark-read', verifyTeamAuth, portalController.markPortalMessagesRead);
    router.get('/api/portal/announcements', verifyTeamAuth, portalController.getPortalAnnouncements);
    router.post('/api/portal/announcements/:id/mark-read', verifyTeamAuth, portalController.markPortalAnnouncementRead);

    router.get('/api/portal/od-letter/status', verifyTeamAuth, odController.getPortalOdStatus);
    router.post('/api/portal/od-letter/request', verifyTeamAuth, portalRequestLimiter, odController.submitPortalOdRequest);
    router.get('/api/portal/od-letter/download', verifyTeamAuth, odController.downloadPortalOdPdf);

    // ==========================================
    // ADMINISTRATIVE CONSOLE API (RBAC + MFA)
    // ==========================================
    router.post('/api/admin/login', adminLoginLimiter, adminController.adminLogin);
    router.post('/api/admin/mfa/verify', adminLoginLimiter, adminController.adminVerifyMfa);
    router.post('/api/admin/mfa/setup', verifyAdmin, adminController.setupAdminMfa);
    router.post('/api/admin/logout', verifyAdmin, adminController.adminLogout);
    router.get('/api/admin/verify-session', verifyAdmin, adminController.verifyAdminSession);

    router.get('/api/admin/operators', verifyAdmin, requireRole(ROLES.SUPER_ADMIN), adminController.listOperators);
    router.post('/api/admin/operators', verifyAdmin, requireRole(ROLES.SUPER_ADMIN), adminController.createOperator);

    router.get('/api/admin/data', verifyAdmin, requirePermission('teams:read'), adminController.getAdminDashboardData);
    router.get('/api/admin/sponsors', verifyAdmin, requirePermission('teams:read'), adminController.listSponsorsAdmin);
    router.get('/api/team/:id', verifyAdmin, requirePermission('teams:read'), adminController.getTeamByIdAdmin);
    router.get('/api/registration/count', verifyAdmin, requirePermission('teams:read'), adminController.getRegistrationCountAdmin);

    router.post('/api/admin/update_team', verifyAdmin, requirePermission('teams:update'), adminController.updateTeamPostHandler);
    router.post('/api/team/:id/update', verifyAdmin, requirePermission('teams:update'), adminController.updateTeamPostHandler);

    router.post('/api/admin/verify_payment', verifyAdmin, requirePermission('payments:verify'), adminController.verifyPaymentAdmin);
    router.post('/api/admin/reject_payment', verifyAdmin, requirePermission('payments:reject'), adminController.rejectPaymentAdmin);
    router.post('/api/admin/restore_payment', verifyAdmin, requirePermission('payments:restore'), adminController.restorePaymentAdmin);
    router.post('/api/admin/resend_confirmation', verifyAdmin, requirePermission('payments:verify'), adminController.resendConfirmationAdmin);
    router.get('/api/admin/od_letter/:teamId', verifyAdmin, requirePermission('od:download'), adminController.downloadAdminOdPdf);
    router.post('/api/admin/delete_team', verifyAdmin, requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN), adminController.deleteTeamAdmin);

    router.get('/api/admin/change-requests', verifyAdmin, requirePermission('change_requests:review'), adminController.listChangeRequestsAdmin);
    router.post('/api/admin/change-requests/:id/approve', verifyAdmin, requirePermission('change_requests:review'), adminController.approveChangeRequestAdmin);
    router.post('/api/admin/change-requests/:id/reject', verifyAdmin, requirePermission('change_requests:review'), adminController.rejectChangeRequestAdmin);

    router.get('/api/admin/communications/teams', verifyAdmin, requirePermission('comms:read'), adminController.getAdminCommTeams);
    router.get('/api/admin/communications/messages/:teamId', verifyAdmin, requirePermission('comms:read'), adminController.getAdminTeamMessages);
    router.post('/api/admin/communications/message', verifyAdmin, requirePermission('comms:send'), adminController.postAdminTeamMessage);

    router.get('/api/admin/communications/announcements', verifyAdmin, requirePermission('comms:read'), adminController.listAnnouncementsAdmin);
    router.get('/api/admin/communications/announcement/:id', verifyAdmin, requirePermission('comms:read'), adminController.getAnnouncementByIdAdmin);
    router.post('/api/admin/communications/announcement', verifyAdmin, requirePermission('announcements:publish'), adminController.createAnnouncementAdmin);
    router.delete('/api/admin/communications/announcement/:id', verifyAdmin, requirePermission('announcements:publish'), adminController.deleteAnnouncementAdmin);

    router.get('/api/admin/od-letters', verifyAdmin, requirePermission('od:read'), odController.listAdminOdLetters);
    router.post('/api/admin/od-letters/:id/approve', verifyAdmin, requirePermission('od:approve'), odController.approveAdminOdLetter);
    router.post('/api/admin/od-letters/:id/reject', verifyAdmin, requirePermission('od:reject'), odController.rejectAdminOdLetter);
    router.post('/api/admin/od-letters/:id/revoke', verifyAdmin, requirePermission('od:revoke'), odController.revokeAdminOdLetter);

    router.get('/api/admin/activity-log', verifyAdmin, requirePermission('logs:read'), adminController.getActivityLogsAdmin);
    router.post('/api/admin/clear-activity-log', verifyAdmin, requireRole(ROLES.SUPER_ADMIN), adminController.clearActivityLogsAdmin);
    router.get('/api/admin/backup-db', verifyAdmin, requireRole(ROLES.SUPER_ADMIN), adminController.exportDatabaseBackupAdmin);

    // ==========================================
    // ATTENDANCE CHECK-IN TERMINAL API
    // ==========================================
    router.post('/api/attendance/login', attendanceLoginLimiter, attendanceController.attendanceLogin);
    router.get('/api/attendance/verify-session', attendanceController.verifyAttendanceSession);
    router.post('/api/attendance/logout', attendanceController.attendanceLogout);
    router.get('/api/attendance/scan_info/:teamId', verifyAttendanceAuth, attendanceController.scanInfo);
    router.post('/api/attendance/mark_members', verifyAttendanceAuth, attendanceController.markMembers);
    router.post('/api/attendance/toggle_member', verifyAttendanceAuth, attendanceController.toggleMember);
    router.get('/api/attendance/all', verifyAttendanceAuth, attendanceController.listAllAttendance);

    return router;
}

module.exports = {
    createRouter
};
