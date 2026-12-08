'use strict';

const { z } = require('zod');
const {
    cleanNonEmptyString,
    safeHumanName,
    isValidEmail,
    isValidPhone,
    normalizeWhitespace,
    TRANSACTION_ID_REGEX
} = require('../../../shared/validators');
const { ROLES, TEAM_LIMITS } = require('../../../shared/constants');

const loginSchema = z.object({
    username: cleanNonEmptyString(2, 64, 'Username'),
    password: z.string({ required_error: 'Password is required.' }).min(1, 'Password is required.').max(128, 'Password too long.'),
    totpCode: z.string().optional().transform((v) => (v ? v.trim() : ''))
});

const mfaVerifySchema = z.object({
    challengeToken: cleanNonEmptyString(10, 2000, 'Challenge token'),
    code: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => /^\d{6}$/.test(v), {
        message: 'A valid 6-digit verification code is required.'
    })
});

const otpEmailSchema = z.object({
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'A valid email address is required.'
    }),
    purpose: z.enum(['registration', 'portal_login', 'admin_mfa']).optional().default('registration'),
    teamId: z.string().optional().transform((v) => normalizeWhitespace(v || '').toUpperCase())
});

const verifyEmailOtpSchema = z.object({
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'A valid email address is required.'
    }),
    otp: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => /^\d{6}$/.test(v), {
        message: 'A 6-digit OTP code is required.'
    }),
    purpose: z.enum(['registration', 'portal_login', 'admin_mfa']).optional().default('registration')
});

const otpPhoneSchema = z.object({
    phone: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => isValidPhone(v, 'India'), {
        message: 'A valid 10-digit Indian mobile number is required.'
    }),
    purpose: z.enum(['registration']).optional().default('registration')
});

const verifyPhoneOtpSchema = z.object({
    phone: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => isValidPhone(v, 'India'), {
        message: 'A valid 10-digit Indian mobile number is required.'
    }),
    otp: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => /^\d{6}$/.test(v), {
        message: 'A 6-digit OTP code is required.'
    })
});

const rawMemberSchema = z.object({
    name: safeHumanName('Participant name'),
    age: z.coerce.number().int().min(TEAM_LIMITS.MIN_AGE).max(TEAM_LIMITS.MAX_AGE).optional().default(20),
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'Valid participant email address is required.'
    }),
    phone: z.string().transform((v) => normalizeWhitespace(v)),
    whatsapp: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    sameAsLeader: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === 'true'),
    college: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    department: z.string().optional().transform((v) => normalizeWhitespace(v || 'Cyber Security')),
    year: z.string().optional().transform((v) => normalizeWhitespace(v || '3rd Year')),
    registerNo: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    register_no: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    district: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    state: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    country: z.string().optional().transform((v) => normalizeWhitespace(v || 'India')),
    role: z.enum(['LEADER', 'MEMBER']).optional(),
    laptopAck: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === 'true'),
    internetAck: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === 'true')
});

const registrationPayloadSchema = z.object({
    teamName: cleanNonEmptyString(2, 64, 'Team Name').refine(
        (v) => /^[a-zA-Z0-9 _.,'()-]+$/.test(v),
        { message: 'Team Name contains unsupported characters.' }
    ),
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'Valid Team Leader email address is required.'
    }),
    event: z.string().optional().transform((v) => normalizeWhitespace(v || 'XPLOITX 2027 National CTF')),
    participationType: z.enum(['offline', 'online']).optional().default('offline'),
    day: z.string().optional().transform((v) => normalizeWhitespace(v || 'Day 1 & 2')),
    utrNumber: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    captchaToken: cleanNonEmptyString(10, 2000, 'CAPTCHA token'),
    captchaAnswer: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => /^-?\d{1,4}$/.test(v), {
        message: 'Valid CAPTCHA answer is required.'
    }),
    emailVerificationToken: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    phoneVerificationToken: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    draftToken: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    idempotencyKey: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    members: z.array(rawMemberSchema).min(TEAM_LIMITS.MIN_MEMBERS, 'At least 1 Team Leader is required.').max(TEAM_LIMITS.MAX_MEMBERS, 'Maximum 4 team members allowed.')
});

const portalLoginSchema = z.object({
    teamId: cleanNonEmptyString(4, 32, 'Team ID').transform((v) => v.toUpperCase()),
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'Valid registered email is required.'
    }),
    otp: z.string().optional().transform((v) => normalizeWhitespace(v || ''))
});

const changeRequestSchema = z.object({
    requestType: z.enum([
        'UPDATE_MEMBER',
        'ADD_MEMBER',
        'REMOVE_MEMBER',
        'SWAP_MEMBER',
        'UPDATE_TEAM_NAME',
        'TEAM_NAME',
        'ADD_REMOVE_MEMBER',
        'DETAILS_CORRECTION'
    ]),
    targetMemberId: z.union([z.string(), z.number()]).optional(),
    target_member_id: z.union([z.string(), z.number()]).optional(),
    reason: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    requestedData: z.record(z.any()).optional(),
    requested_data: z.record(z.any()).optional()
});

const teamMessageSchema = z.object({
    teamId: z.string().optional().transform((v) => normalizeWhitespace(v || '').toUpperCase()),
    messageText: cleanNonEmptyString(1, 2000, 'Message'),
    category: z.enum(['General', 'Technical', 'Payment', 'OD Letter', 'Roster', 'Urgent']).optional().default('General'),
    idempotencyKey: z.string().optional().transform((v) => normalizeWhitespace(v || ''))
});

const announcementSchema = z.object({
    title: cleanNonEmptyString(2, 160, 'Announcement title'),
    content: cleanNonEmptyString(2, 5000, 'Announcement content'),
    category: z.enum([
        'General',
        'Schedule',
        'Rules',
        'Urgent',
        'OD Notice',
        'Technical',
        'Challenge Release',
        'Rule Clarification',
        'Technical Maintenance',
        'Logistics',
        'Reminder'
    ]).optional().default('General'),
    targetAudience: z.enum(['ALL', 'OFFLINE', 'ONLINE', 'VERIFIED', 'PENDING', 'BOTH', 'NATIONAL', 'INTERNATIONAL'])
        .optional()
        .default('ALL')
        .transform((val) => {
            if (val === 'BOTH') return 'ALL';
            if (val === 'NATIONAL') return 'OFFLINE';
            if (val === 'INTERNATIONAL') return 'ONLINE';
            return val;
        }),
    isUrgent: z.union([z.boolean(), z.number(), z.string()]).optional().transform((v) => v === true || v === 1 || v === '1' || v === 'true'),
    idempotencyKey: z.string().optional().transform((v) => normalizeWhitespace(v || ''))
});

const internationalInterestSchema = z.object({
    name: safeHumanName('Full Name'),
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'A valid email address is required.'
    }),
    country: cleanNonEmptyString(2, 80, 'Country'),
    organization: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    teamSize: z.union([z.string(), z.number()]).optional().transform((v) => normalizeWhitespace(String(v || '2'))),
    discord: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    roleType: z.enum(['Student', 'Researcher', 'Professional', 'Other']).optional().default('Student')
});

const createOperatorSchema = z.object({
    username: cleanNonEmptyString(3, 48, 'Username').refine((v) => /^[a-zA-Z0-9 _.-]+$/.test(v), {
        message: 'Username contains invalid characters.'
    }),
    email: z.string().optional().transform((v) => (v ? normalizeWhitespace(v).toLowerCase() : '')).refine((v) => !v || isValidEmail(v), {
        message: 'Invalid operator email.'
    }),
    role: z.enum([
        ROLES.SUPER_ADMIN,
        ROLES.ADMIN,
        ROLES.COORDINATOR,
        ROLES.REGISTRATION_MANAGER,
        ROLES.ATTENDANCE_MANAGER
    ]),
    password: z.string().min(10, 'Operator password must be at least 10 characters.').max(128)
});

function validateUtrFormat(utr, isOffline) {
    if (!isOffline) return true;
    const clean = normalizeWhitespace(utr);
    if (['FREE_ENTRY', 'FREE_PASS', 'NOT_PROVIDED'].includes(clean.toUpperCase())) return false;
    return TRANSACTION_ID_REGEX.test(clean);
}

module.exports = {
    loginSchema,
    mfaVerifySchema,
    otpEmailSchema,
    verifyEmailOtpSchema,
    otpPhoneSchema,
    verifyPhoneOtpSchema,
    registrationPayloadSchema,
    portalLoginSchema,
    changeRequestSchema,
    teamMessageSchema,
    announcementSchema,
    internationalInterestSchema,
    createOperatorSchema,
    validateUtrFormat
};
