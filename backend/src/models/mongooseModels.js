'use strict';

const mongoose = require('mongoose');

const teamSchema = new mongoose.Schema({
    team_id: { type: String, unique: true, required: true, index: true },
    name: { type: String, required: true },
    name_lower: { type: String, index: true },
    email: { type: String, required: true },
    email_lower: { type: String, index: true },
    event: { type: String, default: 'XPLOITX 2027 National CTF' },
    participation_type: { type: String, default: 'offline' },
    day: { type: String, default: 'Day 1 & 2' },
    transaction_id: { type: String, index: true },
    payment_proof: String,
    payment_proof_data: String,
    payment_verified: { type: Number, default: 0, index: true },
    rejection_reason: String,
    verified_by: String,
    verified_at: Date,
    amount_inr: { type: Number, default: 150 },
    terms_version: { type: String, default: 'v2027.1' },
    terms_accepted_at: { type: Date, default: Date.now },
    created_at: { type: Date, default: Date.now, index: true }
});

const memberSchema = new mongoose.Schema({
    team_id: { type: String, required: true, index: true },
    name: { type: String, required: true },
    age: Number,
    email: { type: String, index: true },
    email_lower: { type: String, index: true },
    phone: { type: String, index: true },
    whatsapp: String,
    college: String,
    district: String,
    state: String,
    department: String,
    year: String,
    register_no: String,
    country: { type: String, default: 'India' },
    role: { type: String, enum: ['LEADER', 'MEMBER'], default: 'MEMBER' },
    attendance_status: { type: String, default: 'ABSENT' },
    entry_time: Date,
    laptop_ack: { type: Boolean, default: false },
    internet_ack: { type: Boolean, default: false },
    tech_ack_timestamp: Date,
    tech_ack_policy_version: String
});

const technicalAcknowledgementSchema = new mongoose.Schema({
    participant_id: { type: String, required: true, index: true },
    team_id: { type: String, required: true, index: true },
    member_email: String,
    member_role: String,
    laptop_acknowledged: { type: Boolean, required: true, default: false },
    internet_acknowledged: { type: Boolean, required: true, default: false },
    accepted_at: { type: Date, required: true, default: Date.now },
    policy_version: { type: String, required: true },
    created_at: { type: Date, default: Date.now }
});

const attendanceSchema = new mongoose.Schema({
    team_id: { type: String, unique: true, required: true, index: true },
    team_name: String,
    team_leader_name: String,
    team_leader_phone: String,
    status: { type: String, default: 'ABSENT' },
    entry_time: { type: Date, default: Date.now },
    marked_by: String
});

const otpSchema = new mongoose.Schema({
    email: { type: String, required: true, index: true },
    purpose: { type: String, default: 'registration', index: true },
    otp: { type: String, required: true },
    expires_at: { type: Date, required: true, index: { expires: 0 } },
    attempts: { type: Number, default: 0 },
    last_sent_at: { type: Date, default: Date.now },
    created_at: { type: Date, default: Date.now }
});

const phoneOtpSchema = new mongoose.Schema({
    phone: { type: String, required: true, index: true },
    purpose: { type: String, default: 'registration', index: true },
    otp: { type: String, required: true },
    expires_at: { type: Date, required: true, index: { expires: 0 } },
    attempts: { type: Number, default: 0 },
    last_sent_at: { type: Date, default: Date.now },
    created_at: { type: Date, default: Date.now }
});

const registrationDraftSchema = new mongoose.Schema({
    draft_token: { type: String, unique: true, required: true, index: true },
    participation_type: { type: String, default: 'offline' },
    step: { type: Number, default: 1 },
    team_name: String,
    leader_email: String,
    leader_phone: String,
    email_verified: { type: Number, default: 0 },
    phone_verified: { type: Number, default: 0 },
    terms_version: String,
    terms_accepted_at: Date,
    team_size: { type: Number, default: 1 },
    draft_data: String,
    created_at: { type: Date, default: Date.now },
    expires_at: { type: Date, required: true, index: { expires: 0 } }
});

const teamChangeRequestSchema = new mongoose.Schema({
    team_id: { type: String, required: true, index: true },
    team_db_id: { type: String },
    requester_member_id: { type: String, required: true },
    requester_name: { type: String, required: true },
    requester_email: { type: String, required: true },
    requester_role: { type: String, required: true },
    request_type: { type: String, required: true },
    target_member_id: String,
    target_member_name: String,
    requested_data: { type: String, required: true },
    current_data: String,
    status: { type: String, default: 'PENDING', enum: ['PENDING', 'APPROVED', 'REJECTED'], index: true },
    admin_notes: String,
    reviewed_by: String,
    reviewed_at: Date,
    created_at: { type: Date, default: Date.now, index: true }
});

const teamNotificationSchema = new mongoose.Schema({
    team_id: { type: String, required: true, index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, default: 'INFO' },
    is_read: { type: Number, default: 0 },
    created_at: { type: Date, default: Date.now, index: true }
});

const teamMessageSchema = new mongoose.Schema({
    team_id: { type: String, required: true, index: true },
    sender_type: { type: String, required: true, enum: ['TEAM', 'ADMIN'] },
    sender_name: { type: String, required: true },
    sender_email: String,
    sender_role: String,
    message_text: { type: String, required: true },
    category: { type: String, default: 'General' },
    is_read: { type: Number, default: 0, index: true },
    idempotency_key: { type: String, sparse: true, unique: true },
    created_at: { type: Date, default: Date.now, index: true }
});

const announcementSchema = new mongoose.Schema({
    title: { type: String, required: true },
    content: { type: String, required: true },
    category: { type: String, required: true, default: 'General' },
    target_audience: { type: String, default: 'ALL', index: true },
    author_name: { type: String, required: true },
    is_urgent: { type: Number, default: 0, index: true },
    idempotency_key: { type: String, sparse: true, unique: true },
    created_at: { type: Date, default: Date.now, index: true }
});

const announcementReadSchema = new mongoose.Schema({
    announcement_id: { type: String, required: true, index: true },
    team_id: { type: String, required: true, index: true },
    read_at: { type: Date, default: Date.now }
});
announcementReadSchema.index({ announcement_id: 1, team_id: 1 }, { unique: true });

const odLetterSchema = new mongoose.Schema({
    team_id: { type: String, required: true, index: true },
    team_db_id: { type: String },
    reference_id: { type: String, unique: true, required: true, index: true },
    status: { type: String, required: true, default: 'PENDING', enum: ['PENDING', 'APPROVED', 'REJECTED', 'REVOKED'], index: true },
    requested_by_member_id: String,
    requested_by_name: String,
    requested_by_email: String,
    requested_at: { type: Date, default: Date.now },
    reviewed_by: String,
    reviewed_at: Date,
    admin_notes: String,
    rejection_reason: String,
    revocation_reason: String,
    revoked_at: Date,
    roster_snapshot: String,
    verification_hash: String,
    download_count: { type: Number, default: 0 },
    last_downloaded_at: Date,
    created_at: { type: Date, default: Date.now, index: true }
});

const revokedTokenSchema = new mongoose.Schema({
    token_hash: { type: String, unique: true, required: true, index: true },
    expires_at: { type: Date, required: true, index: { expires: 0 } },
    created_at: { type: Date, default: Date.now }
});

const activityLogSchema = new mongoose.Schema({
    timestamp: { type: String, required: true },
    actor: { type: String, default: 'SYSTEM' },
    actor_role: { type: String, default: 'system' },
    ip: { type: String, default: '' },
    action: { type: String, required: true, index: true },
    details: { type: String, default: '' },
    formatted: { type: String, required: true },
    created_at: { type: Date, default: Date.now, index: true }
});

const counterSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 }
});

const adminUserSchema = new mongoose.Schema({
    username: { type: String, required: true },
    username_lower: { type: String, unique: true, required: true, index: true },
    email: String,
    role: {
        type: String,
        required: true,
        enum: ['super_admin', 'admin', 'coordinator', 'registration_manager', 'attendance_manager'],
        default: 'admin'
    },
    password_hash: { type: String, required: true },
    mfa_enabled: { type: Boolean, default: false },
    mfa_secret: String,
    is_active: { type: Boolean, default: true },
    failed_attempts: { type: Number, default: 0 },
    locked_until: Date,
    last_login_at: Date,
    created_at: { type: Date, default: Date.now }
});

const paymentProofBlobSchema = new mongoose.Schema({
    filename: { type: String, unique: true, required: true, index: true },
    team_id: { type: String, index: true },
    mime_type: { type: String, required: true },
    size_bytes: { type: Number, required: true },
    data_base64: { type: String, required: true },
    created_at: { type: Date, default: Date.now }
});

const usedCaptchaSchema = new mongoose.Schema({
    nonce: { type: String, unique: true, required: true, index: true },
    expires_at: { type: Date, required: true, index: { expires: 0 } }
});

const internationalInterestSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, unique: true, required: true, index: true },
    country: { type: String, required: true },
    organization: String,
    role_type: { type: String, default: 'Student' },
    track_interest: { type: String, default: 'International Online' },
    created_at: { type: Date, default: Date.now }
});

const Team = mongoose.models.Team || mongoose.model('Team', teamSchema);
const Member = mongoose.models.Member || mongoose.model('Member', memberSchema);
const Attendance = mongoose.models.Attendance || mongoose.model('Attendance', attendanceSchema);
const Otp = mongoose.models.Otp || mongoose.model('Otp', otpSchema);
const PhoneOtp = mongoose.models.PhoneOtp || mongoose.model('PhoneOtp', phoneOtpSchema);
const ActivityLog = mongoose.models.ActivityLog || mongoose.model('ActivityLog', activityLogSchema);
const TechnicalAcknowledgement = mongoose.models.TechnicalAcknowledgement || mongoose.model('TechnicalAcknowledgement', technicalAcknowledgementSchema);
const RegistrationDraft = mongoose.models.RegistrationDraft || mongoose.model('RegistrationDraft', registrationDraftSchema);
const TeamChangeRequest = mongoose.models.TeamChangeRequest || mongoose.model('TeamChangeRequest', teamChangeRequestSchema);
const TeamNotification = mongoose.models.TeamNotification || mongoose.model('TeamNotification', teamNotificationSchema);
const TeamMessage = mongoose.models.TeamMessage || mongoose.model('TeamMessage', teamMessageSchema);
const Announcement = mongoose.models.Announcement || mongoose.model('Announcement', announcementSchema);
const AnnouncementRead = mongoose.models.AnnouncementRead || mongoose.model('AnnouncementRead', announcementReadSchema);
const OdLetter = mongoose.models.OdLetter || mongoose.model('OdLetter', odLetterSchema);
const RevokedToken = mongoose.models.RevokedToken || mongoose.model('RevokedToken', revokedTokenSchema);
const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
const AdminUser = mongoose.models.AdminUser || mongoose.model('AdminUser', adminUserSchema);
const PaymentProofBlob = mongoose.models.PaymentProofBlob || mongoose.model('PaymentProofBlob', paymentProofBlobSchema);
const UsedCaptcha = mongoose.models.UsedCaptcha || mongoose.model('UsedCaptcha', usedCaptchaSchema);
const InternationalInterest = mongoose.models.InternationalInterest || mongoose.model('InternationalInterest', internationalInterestSchema);

module.exports = {
    Team,
    Member,
    Attendance,
    Otp,
    PhoneOtp,
    ActivityLog,
    TechnicalAcknowledgement,
    RegistrationDraft,
    TeamChangeRequest,
    TeamNotification,
    TeamMessage,
    Announcement,
    AnnouncementRead,
    OdLetter,
    RevokedToken,
    Counter,
    AdminUser,
    PaymentProofBlob,
    UsedCaptcha,
    InternationalInterest
};
