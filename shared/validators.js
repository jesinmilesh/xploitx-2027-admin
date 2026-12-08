'use strict';

const { z } = require('zod');
const { NATIONAL_PACKAGE_PRICING, TEAM_LIMITS } = require('./constants');

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const INDIAN_PHONE_REGEX = /^[6-9]\d{9}$/;
const INTERNATIONAL_PHONE_REGEX = /^\+?[1-9]\d{6,14}$/;
const TRANSACTION_ID_REGEX = /^[A-Za-z0-9._-]{6,64}$/;
const YEAR_OF_STUDY_REGEX = /^(1|2|3|4|5|I|II|III|IV|V|1st|2nd|3rd|4th|5th|PG|Other)$/i;

function normalizeWhitespace(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/\s+/g, ' ').trim();
}

function normalizePhoneDigits(phone, { stripCountryCode91 = true } = {}) {
    const raw = String(phone || '').trim();
    const digits = raw.replace(/\D/g, '');
    if (!digits) return '';
    if (stripCountryCode91 && digits.length === 12 && digits.startsWith('91')) {
        return digits.slice(2);
    }
    if (stripCountryCode91 && digits.length === 11 && digits.startsWith('0')) {
        return digits.slice(1);
    }
    if (stripCountryCode91 && digits.length >= 10 && raw.includes('+91')) {
        return digits.slice(-10);
    }
    return digits;
}

function isValidEmail(email) {
    const clean = normalizeWhitespace(email).toLowerCase();
    return clean.length >= 5 && clean.length <= 150 && EMAIL_REGEX.test(clean);
}

function isValidPhone(phone, country = 'India') {
    const raw = normalizeWhitespace(phone);
    const isIndia = !country || String(country).trim().toLowerCase() === 'india' || String(country).trim().toUpperCase() === 'IN';
    if (isIndia) {
        const local10 = normalizePhoneDigits(raw, { stripCountryCode91: true });
        return INDIAN_PHONE_REGEX.test(local10);
    }
    const compact = raw.replace(/[\s()-]/g, '');
    return INTERNATIONAL_PHONE_REGEX.test(compact);
}

const cleanNonEmptyString = (minLen, maxLen, fieldLabel) =>
    z.string({
        required_error: `${fieldLabel} is required.`,
        invalid_type_error: `${fieldLabel} must be text.`
    })
        .transform((val) => normalizeWhitespace(val))
        .refine((val) => val.length >= minLen, {
            message: `${fieldLabel} must be at least ${minLen} characters.`
        })
        .refine((val) => val.length <= maxLen, {
            message: `${fieldLabel} cannot exceed ${maxLen} characters.`
        });

const safeHumanName = (fieldLabel = 'Name') =>
    cleanNonEmptyString(2, 80, fieldLabel).refine(
        (val) => /^[a-zA-Z0-9 .,'()/-]+$/.test(val),
        { message: `${fieldLabel} contains invalid characters.` }
    );

const registrationMemberSchema = z.object({
    name: safeHumanName('Member name'),
    age: z.coerce.number().int().min(TEAM_LIMITS.MIN_AGE, 'Age must be at least 15.').max(TEAM_LIMITS.MAX_AGE, 'Age must be 65 or under.').optional().default(20),
    email: z.string().transform((v) => normalizeWhitespace(v).toLowerCase()).refine(isValidEmail, {
        message: 'Valid member email address is required.'
    }),
    phone: z.string().transform((v) => normalizeWhitespace(v)).refine((v) => isValidPhone(v, 'India'), {
        message: 'Valid 10-digit Indian mobile number is required.'
    }),
    whatsapp: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    sameAsLeader: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === 'true'),
    college: cleanNonEmptyString(2, 160, 'Institution / College'),
    department: cleanNonEmptyString(1, 100, 'Department').optional().default('Cyber Security'),
    year: z.string().optional().transform((v) => normalizeWhitespace(v || '2nd Year')).refine(
        (v) => v.length <= 32,
        { message: 'Year of study is too long.' }
    ),
    registerNo: z.string().optional().transform((v) => normalizeWhitespace(v || '')),
    district: cleanNonEmptyString(2, 80, 'District / City').optional().default('Chennai'),
    state: cleanNonEmptyString(2, 80, 'State').optional().default('Tamil Nadu'),
    country: cleanNonEmptyString(2, 80, 'Country').optional().default('India'),
    laptopAck: z.boolean().optional().default(false),
    internetAck: z.boolean().optional().default(false)
});

function calculateExpectedFee(teamSize, track = 'offline') {
    if (String(track).toLowerCase() === 'online') {
        return 0;
    }
    const size = Number(teamSize);
    return NATIONAL_PACKAGE_PRICING[size] || null;
}

module.exports = {
    EMAIL_REGEX,
    INDIAN_PHONE_REGEX,
    INTERNATIONAL_PHONE_REGEX,
    TRANSACTION_ID_REGEX,
    YEAR_OF_STUDY_REGEX,
    normalizeWhitespace,
    normalizePhoneDigits,
    isValidEmail,
    isValidPhone,
    cleanNonEmptyString,
    safeHumanName,
    registrationMemberSchema,
    calculateExpectedFee
};
