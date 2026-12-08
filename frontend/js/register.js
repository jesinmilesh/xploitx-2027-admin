/**
 * XPLOITX 2027 — Production Guided Registration System
 * 
 * 5-Stage Guided National Offline Registration Wizard:
 * Stage 1: Team Leader Details (Email OTP, Phone OTP, Anti-bot CAPTCHA, Uniqueness checks)
 * Stage 2: Competition Rules & Operational Terms (scroll-to-bottom unlock)
 * Stage 3: Squad Size & Member Details (1 to 4 conditional forms; no OTP for teammates)
 * Stage 4: Review & Payment (Authoritative Package Pricing, UPI QR, UTR, Screenshot upload)
 * Stage 5: Registration Confirmation (Team ID, copy action, direct portal link)
 * 
 * Resumable Drafts with 7-Day Server & Local Retention
 */

(function () {
    'use strict';

    // Application State
    let currentStep = 1;
    let maxStepReached = 1;
    let selectedTeamSize = 2; // Default: 2 members (Leader + 1)
    let isEmailVerified = false;
    let emailVerificationToken = sessionStorage.getItem('xploitx_email_token') || '';
    let phoneOtpRequired = false;
    let isPhoneVerified = false;
    let phoneVerificationToken = sessionStorage.getItem('xploitx_phone_token') || '';
    let termsScrolledToBottom = false;
    let termsAccepted = false;
    let termsAcceptedAt = null;
    let termsVersion = 'v2027.1';
    let uploadedPaymentBase64 = '';
    let uploadedPaymentFile = null;
    let draftToken = null;
    let leaderTechAck = { laptopAck: false, internetAck: false };
    let squadMembersData = []; // Array of { name, age, college, year, state, city, email, phone, sameAsLeader, laptopAck, internetAck }
    let registrationIdempotencyKey = (window.crypto && window.crypto.randomUUID)
        ? window.crypto.randomUUID()
        : `reg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const API_BASE_URL = window.location.origin;

    // Authoritative Package Pricing (Matches server-side authority)
    const NATIONAL_PACKAGE_PRICING = {
        1: 150,
        2: 300,
        3: 450,
        4: 600
    };

    // DOM Elements Cache
    let stepNodes = [];
    let stepLines = [];
    let stepPanes = [];

    function initApp() {
        initDOMElements();
        initDefaultSquadData();
        setupEventListeners();
        loadCapabilitiesConfig();
        fetchCaptchaChallenge();
        checkExistingDraft();
        updateUIForStep(1);
    }

    async function loadCapabilitiesConfig() {
        try {
            const res = await fetch(`${API_BASE_URL}/api/registration/pricing-config`);
            const data = await res.json();
            if (res.ok && data && data.capabilities) {
                phoneOtpRequired = Boolean(data.capabilities.phoneOtpEnabled);
            }
        } catch {
            phoneOtpRequired = false;
        }
        const phoneOtpBox = document.getElementById('phone-otp-box');
        const phoneSmsNotice = document.getElementById('phone-sms-unavailable-note');
        if (phoneOtpBox) phoneOtpBox.style.display = phoneOtpRequired ? 'block' : 'none';
        if (phoneSmsNotice) phoneSmsNotice.style.display = phoneOtpRequired ? 'none' : 'flex';
        if (!phoneOtpRequired) {
            isPhoneVerified = true;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initApp);
    } else {
        initApp();
    }

    function initDOMElements() {
        stepNodes = [
            document.getElementById('step-node-1'),
            document.getElementById('step-node-2'),
            document.getElementById('step-node-3'),
            document.getElementById('step-node-4'),
            document.getElementById('step-node-5')
        ];

        stepLines = [
            document.getElementById('step-line-1'),
            document.getElementById('step-line-2'),
            document.getElementById('step-line-3'),
            document.getElementById('step-line-4')
        ];

        stepPanes = [
            document.getElementById('step-1-content'),
            document.getElementById('step-2-content'),
            document.getElementById('step-3-content'),
            document.getElementById('step-4-content'),
            document.getElementById('step-5-content')
        ];
    }

    function initDefaultSquadData() {
        // Initialize slots for up to 3 squad members (excluding leader)
        squadMembersData = [
            { name: '', age: '', college: '', year: '3rd Year', state: '', city: '', email: '', phone: '', laptopAck: false, internetAck: false },
            { name: '', age: '', college: '', year: '3rd Year', state: '', city: '', email: '', phone: '', laptopAck: false, internetAck: false },
            { name: '', age: '', college: '', year: '3rd Year', state: '', city: '', email: '', phone: '', laptopAck: false, internetAck: false }
        ];
        renderSquadMemberForms(selectedTeamSize);
    }

    function setupEventListeners() {
        // Real-time duplicate check on blur for Leader fields
        const emailInput = document.getElementById('leaderEmail');
        if (emailInput) {
            emailInput.addEventListener('blur', function () {
                checkEmailUniqueness(this.value.trim());
            });
        }

        const phoneInput = document.getElementById('leaderPhone');
        if (phoneInput) {
            phoneInput.addEventListener('blur', function () {
                checkPhoneUniqueness(this.value.trim());
            });
        }

        // Sync Leader institution & location for squad members opted into "Same as Leader"
        ['leaderCollege', 'leaderState', 'leaderCity'].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                const evtName = el.tagName === 'SELECT' ? 'change' : 'input';
                el.addEventListener(evtName, syncSameAsLeaderMembers);
            }
        });

        // Auto-save draft on inputs
        const form = document.getElementById('ctf-registration-form');
        if (form) {
            form.addEventListener('input', debounce(function () {
                saveRegistrationDraft(false);
            }, 1000));
        }

        // Drag & Drop for payment screenshot
        const dropzone = document.getElementById('swiss-dropzone');
        if (dropzone) {
            ['dragenter', 'dragover'].forEach(eventName => {
                dropzone.addEventListener(eventName, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.add('border-emerald-500', 'bg-emerald-50/50');
                }, false);
            });

            ['dragleave', 'drop'].forEach(eventName => {
                dropzone.addEventListener(eventName, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.remove('border-emerald-500', 'bg-emerald-50/50');
                }, false);
            });

            dropzone.addEventListener('drop', (e) => {
                const dt = e.dataTransfer;
                const files = dt.files;
                if (files && files.length > 0) {
                    const fileInput = document.getElementById('paymentProof');
                    if (fileInput) {
                        fileInput.files = files;
                        handlePaymentFileSelect(fileInput);
                    }
                }
            }, false);
        }
    }

    // ==========================================
    // STEP NAVIGATION
    // ==========================================

    window.navigateToStep = function (targetStep) {
        if (targetStep === currentStep) return;
        if (targetStep > currentStep) {
            goToStep(targetStep);
        } else {
            updateUIForStep(targetStep);
        }
    };

    window.goToStep = async function (targetStep) {
        if (targetStep < 1 || targetStep > 5) return;

        // If advancing, validate current step first
        if (targetStep > currentStep) {
            const isValid = await validateStep(currentStep);
            if (!isValid) return;

            // Sequential progression check
            if (targetStep > currentStep + 1) {
                targetStep = currentStep + 1;
            }
        }

        if (targetStep > maxStepReached) {
            maxStepReached = targetStep;
        }

        if (targetStep === 3) {
            renderTechReadinessDeclarations(selectedTeamSize);
        }

        if (targetStep === 4) {
            try {
                populateReviewSummary();
            } catch (err) {
                console.warn('populateReviewSummary warning:', err);
            }
        }

        // Save progress to draft
        saveRegistrationDraft(false);

        updateUIForStep(targetStep);
        window.scrollTo({ top: 120, behavior: 'smooth' });
    };

    const STEP_TITLES = {
        1: 'Leader Info',
        2: 'Terms & Rules',
        3: 'Squad Members',
        4: 'Review & Pay',
        5: 'Confirmation'
    };

    function updateUIForStep(step) {
        currentStep = step;

        // Update Mobile Step Summary Banner
        const mobStepNum = document.getElementById('mobile-step-num');
        const mobStepTitle = document.getElementById('mobile-step-title');
        const mobProgressBar = document.getElementById('mobile-step-progress-bar');
        if (mobStepNum) mobStepNum.textContent = step;
        if (mobStepTitle) mobStepTitle.textContent = (STEP_TITLES[step] || 'IN PROGRESS').toUpperCase();
        if (mobProgressBar) mobProgressBar.style.width = `${Math.min(100, Math.round((step / 5) * 100))}%`;

        // Update Stepper Nodes
        stepNodes.forEach((node, idx) => {
            if (!node) return;
            const nodeStep = idx + 1;
            const circle = document.getElementById(`step-circle-${nodeStep}`);

            node.classList.remove('active', 'completed');
            if (nodeStep < currentStep) {
                node.classList.add('completed');
                if (circle) circle.innerHTML = '<i class="fas fa-check text-xs"></i>';
            } else if (nodeStep === currentStep) {
                node.classList.add('active');
                if (circle) circle.textContent = nodeStep;
            } else {
                if (circle) circle.textContent = nodeStep;
            }
        });

        // Update Stepper Lines
        stepLines.forEach((line, idx) => {
            if (!line) return;
            if (idx + 1 < currentStep) {
                line.classList.add('completed');
            } else {
                line.classList.remove('completed');
            }
        });

        // Switch Active Pane
        stepPanes.forEach((pane, idx) => {
            if (!pane) return;
            if (idx + 1 === currentStep) {
                pane.style.display = 'block';
            } else {
                pane.style.display = 'none';
            }
        });

        if (step === 1 || (document.getElementById('captchaAnswer')?.value || '').trim()) {
            document.getElementById('stage4-captcha-box')?.classList.add('hidden');
        }
        hideAlertBanner();
    }

    // ==========================================
    // STAGE 1: LEADER DETAILS & VERIFICATION
    // ==========================================

    window.syncStage4CaptchaAnswer = function (val) {
        const capAnsEl = document.getElementById('captchaAnswer');
        if (capAnsEl) capAnsEl.value = val;
    };

    window.fetchCaptchaChallenge = async function () {
        const questionEl = document.getElementById('captcha-question-display');
        const stage4QuestionEl = document.getElementById('stage4-captcha-question-display');
        const tokenInput = document.getElementById('captchaToken');
        if (!questionEl || !tokenInput) return;

        questionEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Loading...';
        if (stage4QuestionEl) stage4QuestionEl.textContent = 'Loading...';
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/captcha-challenge`);
            if (!res.ok) throw new Error('Failed to load challenge');
            const data = await res.json();
            questionEl.textContent = data.question;
            if (stage4QuestionEl) stage4QuestionEl.textContent = data.question;
            tokenInput.value = data.token;
            const ansInput = document.getElementById('captchaAnswer');
            if (ansInput) ansInput.value = '';
            const stage4AnsInput = document.getElementById('stage4CaptchaAnswer');
            if (stage4AnsInput) stage4AnsInput.value = '';
            clearFieldError('captchaAnswer');
        } catch (err) {
            questionEl.textContent = 'Security challenge: What is 7 + 9?';
            if (stage4QuestionEl) stage4QuestionEl.textContent = questionEl.textContent;
            console.error('CAPTCHA load error:', err);
        }
    };

    window.handleSendEmailOTP = async function () {
        const emailInput = document.getElementById('leaderEmail');
        const nameInput = document.getElementById('leaderName');
        const email = (emailInput ? emailInput.value : '').trim().toLowerCase();
        const name = (nameInput ? nameInput.value : '').trim();

        if (!validateEmailFormat(email)) {
            setFieldError('leaderEmail', 'Please enter a valid email address first');
            emailInput?.focus();
            return;
        }

        const isUnique = await checkEmailUniqueness(email);
        if (!isUnique) return;

        const btn = document.getElementById('btn-send-email-otp');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin text-xs"></i> Sending...';
        }

        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/send-otp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, name: name || 'Team Leader' })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                let msg = data.message || `Verification code sent to ${email}. Check your inbox.`;
                showAlertBanner('success', msg);
                const inputRow = document.getElementById('email-otp-input-row');
                if (inputRow) {
                    inputRow.style.display = 'block';
                    setTimeout(() => document.getElementById('emailOtpCode')?.focus(), 150);
                }
                startOtpCountdown('btn-send-email-otp', 'Email');
            } else {
                showAlertBanner('error', data.error || 'Failed to dispatch email verification code.');
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '<i class="fas fa-paper-plane text-xs"></i> Send Verification Code';
                }
            }
        } catch (err) {
            showAlertBanner('error', 'Network error while requesting verification code.');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-paper-plane text-xs"></i> Send Verification Code';
            }
        }
    };

    window.handleVerifyEmailOTP = async function () {
        const email = document.getElementById('leaderEmail')?.value.trim().toLowerCase();
        const otpInput = document.getElementById('emailOtpCode');
        const otp = otpInput ? otpInput.value.trim() : '';

        if (!otp || otp.length < 6) {
            setFieldError('emailOtpCode', 'Please enter the complete 6-digit code');
            return;
        }

        const btn = document.getElementById('btn-verify-email-otp');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Checking...';
        }

        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/verify-otp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, otp })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                isEmailVerified = true;
                emailVerificationToken = data.emailVerificationToken || data.verificationToken || '';
                if (emailVerificationToken) {
                    sessionStorage.setItem('xploitx_email_token', emailVerificationToken);
                }
                clearFieldError('leaderEmail');
                clearFieldError('emailOtpCode');
                document.getElementById('email-otp-input-row').style.display = 'none';
                document.getElementById('btn-send-email-otp').style.display = 'none';
                document.getElementById('email-otp-verified-badge').style.display = 'flex';
                document.getElementById('leaderEmail').readOnly = true;
                showAlertBanner('success', 'Email successfully verified via secure OTP!');
            } else {
                setFieldError('emailOtpCode', data.error || 'Invalid verification code. Please check and re-enter.');
            }
        } catch (err) {
            setFieldError('emailOtpCode', 'Failed to communicate with verification server.');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-check-circle"></i> Confirm Code';
            }
        }
    };

    window.handleSendPhoneOTP = async function () {
        const phoneInput = document.getElementById('leaderPhone');
        const nameInput = document.getElementById('leaderName');
        const phone = (phoneInput ? phoneInput.value : '').replace(/\D/g, '').slice(-10);
        const name = (nameInput ? nameInput.value : '').trim();

        if (!phone || phone.length !== 10 || !/^[6-9]\d{9}$/.test(phone)) {
            setFieldError('leaderPhone', 'Please enter a valid 10-digit Indian mobile number');
            phoneInput?.focus();
            return;
        }

        const isUnique = await checkPhoneUniqueness(phone);
        if (!isUnique) return;

        const btn = document.getElementById('btn-send-phone-otp');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin text-xs"></i> Sending...';
        }

        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/send-phone-otp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phone, name: name || 'Team Leader' })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                let msg = data.message || `Verification code sent to +91 ${phone}.`;
                showAlertBanner('success', msg);
                const inputRow = document.getElementById('phone-otp-input-row');
                if (inputRow) {
                    inputRow.style.display = 'block';
                    setTimeout(() => document.getElementById('phoneOtpCode')?.focus(), 150);
                }
                startOtpCountdown('btn-send-phone-otp', 'Phone');
            } else {
                showAlertBanner('error', data.error || 'Failed to dispatch phone verification code.');
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '<i class="fas fa-paper-plane text-xs"></i> Send Verification Code';
                }
            }
        } catch (err) {
            showAlertBanner('error', 'Network error while requesting phone verification.');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-paper-plane text-xs"></i> Send Verification Code';
            }
        }
    };

    window.handleVerifyPhoneOTP = async function () {
        const phone = document.getElementById('leaderPhone')?.value.replace(/\D/g, '').slice(-10);
        const otpInput = document.getElementById('phoneOtpCode');
        const otp = otpInput ? otpInput.value.trim() : '';

        if (!otp || otp.length < 6) {
            setFieldError('phoneOtpCode', 'Please enter the 6-digit phone verification code');
            return;
        }

        const btn = document.getElementById('btn-verify-phone-otp');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Checking...';
        }

        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/verify-phone-otp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phone, otp })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                isPhoneVerified = true;
                if (data.phoneVerificationToken) {
                    phoneVerificationToken = data.phoneVerificationToken;
                    sessionStorage.setItem('xploitx_phone_token', data.phoneVerificationToken);
                }
                clearFieldError('leaderPhone');
                clearFieldError('phoneOtpCode');
                document.getElementById('phone-otp-input-row').style.display = 'none';
                document.getElementById('btn-send-phone-otp').style.display = 'none';
                document.getElementById('phone-otp-verified-badge').style.display = 'flex';
                document.getElementById('leaderPhone').readOnly = true;
                showAlertBanner('success', 'Phone number successfully verified!');
            } else {
                setFieldError('phoneOtpCode', data.error || 'Invalid phone verification code.');
            }
        } catch (err) {
            setFieldError('phoneOtpCode', 'Failed to communicate with phone verification service.');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-check-circle"></i> Confirm Code';
            }
        }
    };

    function startOtpCountdown(buttonId, typeLabel) {
        const btn = document.getElementById(buttonId);
        if (!btn) return;
        let seconds = 60;
        btn.disabled = true;
        const interval = setInterval(() => {
            seconds--;
            if (seconds <= 0) {
                clearInterval(interval);
                btn.disabled = false;
                btn.innerHTML = `<i class="fas fa-paper-plane text-xs"></i> Resend ${typeLabel} Code`;
            } else {
                btn.innerHTML = `<i class="fas fa-clock text-xs"></i> Resend in ${seconds}s`;
            }
        }, 1000);
    }

    async function checkEmailUniqueness(email) {
        if (!validateEmailFormat(email)) return false;
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/check-email?email=${encodeURIComponent(email)}`);
            const data = await res.json();
            if (data.exists || data.registered) {
                setFieldError('leaderEmail', 'This email address is already registered. Please use another email.');
                return false;
            } else {
                clearFieldError('leaderEmail');
                return true;
            }
        } catch (e) {
            return true;
        }
    }

    async function checkPhoneUniqueness(phone) {
        const cleanPhone = phone.replace(/\D/g, '').slice(-10);
        if (cleanPhone.length !== 10) return false;
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/check-phone?phone=${encodeURIComponent(cleanPhone)}`);
            const data = await res.json();
            if (data.exists || data.registered) {
                setFieldError('leaderPhone', 'This phone number is already registered.');
                return false;
            } else {
                clearFieldError('leaderPhone');
                return true;
            }
        } catch (e) {
            return true;
        }
    }

    // ==========================================
    // STAGE 2: TERMS AND CONDITIONS
    // ==========================================

    window.handleTermsScroll = function (scrollEl) {
        if (!scrollEl || termsScrolledToBottom) return;
        // Check if scrolled within 15px of bottom
        if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 15) {
            termsScrolledToBottom = true;
            const prompt = document.getElementById('terms-scroll-prompt');
            const checkbox = document.getElementById('termsConsent');
            if (prompt) {
                prompt.classList.add('completed');
                prompt.innerHTML = '<i class="fas fa-circle-check text-emerald-600"></i><span>You have reached the bottom of the terms. You may now accept below.</span>';
            }
            if (checkbox) {
                checkbox.disabled = false;
            }
        }
    };

    window.handleTermsCheckboxChange = function (cb) {
        termsAccepted = cb.checked;
        if (termsAccepted) {
            termsAcceptedAt = new Date().toISOString();
            clearFieldError('termsConsent');
        }
    };

    // ==========================================
    // STAGE 3: SQUAD SIZE & MEMBER DETAILS
    // ==========================================

    window.selectTeamSize = function (size) {
        selectedTeamSize = parseInt(size, 10);
        document.getElementById('teamSize').value = selectedTeamSize;

        // Update selected style on package cards
        [1, 2, 3, 4].forEach(s => {
            const card = document.getElementById(`pkg-card-${s}`);
            if (card) {
                if (s === selectedTeamSize) {
                    card.classList.add('selected');
                } else {
                    card.classList.remove('selected');
                }
            }
        });

        // Save current inputs from rendered member forms before re-rendering
        syncCurrentSquadInputs();
        renderSquadMemberForms(selectedTeamSize);
    };

    function syncCurrentSquadInputs() {
        const leaderLaptopEl = document.getElementById('leader_tech_laptop');
        const leaderInternetEl = document.getElementById('leader_tech_internet');
        if (leaderLaptopEl) leaderTechAck.laptopAck = Boolean(leaderLaptopEl.checked);
        if (leaderInternetEl) leaderTechAck.internetAck = Boolean(leaderInternetEl.checked);

        for (let i = 2; i <= 4; i++) {
            const nameEl = document.getElementById(`member_${i}_name`);
            const idx = i - 2;
            const prev = squadMembersData[idx] || {};
            const memLaptopEl = document.getElementById(`member_${i}_tech_laptop`);
            const memInternetEl = document.getElementById(`member_${i}_tech_internet`);
            if (nameEl) {
                squadMembersData[idx] = {
                    name: document.getElementById(`member_${i}_name`)?.value.trim() || '',
                    age: document.getElementById(`member_${i}_age`)?.value.trim() || '',
                    sameAsLeader: Boolean(document.getElementById(`member_${i}_same_as_leader`)?.checked),
                    college: document.getElementById(`member_${i}_college`)?.value.trim() || '',
                    year: document.getElementById(`member_${i}_year`)?.value || '3rd Year',
                    state: document.getElementById(`member_${i}_state`)?.value || '',
                    city: document.getElementById(`member_${i}_city`)?.value.trim() || '',
                    email: document.getElementById(`member_${i}_email`)?.value.trim().toLowerCase() || '',
                    phone: document.getElementById(`member_${i}_phone`)?.value.trim() || '',
                    laptopAck: memLaptopEl ? Boolean(memLaptopEl.checked) : Boolean(prev.laptopAck),
                    internetAck: memInternetEl ? Boolean(memInternetEl.checked) : Boolean(prev.internetAck)
                };
            } else {
                squadMembersData[idx] = {
                    ...prev,
                    laptopAck: memLaptopEl ? Boolean(memLaptopEl.checked) : Boolean(prev.laptopAck),
                    internetAck: memInternetEl ? Boolean(memInternetEl.checked) : Boolean(prev.internetAck)
                };
            }
        }
    }

    function renderSquadMemberForms(totalSize) {
        const container = document.getElementById('squad-members-container');
        const soloMsg = document.getElementById('solo-member-message');
        if (!container) return;

        if (totalSize === 1) {
            container.innerHTML = '';
            if (soloMsg) soloMsg.style.display = 'block';
            renderTechReadinessDeclarations(totalSize);
            return;
        }

        if (soloMsg) soloMsg.style.display = 'none';

        const extraMembersCount = totalSize - 1; // Members 2 to totalSize
        let html = '';

        for (let i = 2; i <= totalSize; i++) {
            const idx = i - 2;
            const data = squadMembersData[idx] || {};

            html += `
            <div class="p-5 bg-white border border-slate-200 rounded-2xl shadow-xs" id="member_card_${i}">
              <div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
                <div class="flex items-center gap-2">
                  <div class="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-800 font-bold font-mono text-xs flex items-center justify-center">
                    #${i}
                  </div>
                  <h3 class="text-sm font-bold text-slate-900">Squad Member ${i} (Operative)</h3>
                </div>
                <span class="text-[11px] font-mono text-slate-500 font-bold bg-slate-100 px-2.5 py-0.5 rounded">NO OTP REQUIRED</span>
              </div>

              <!-- Explicit Same as Leader Synchronization Control -->
              <div class="mb-4 p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                <label for="member_${i}_same_as_leader" class="flex items-center gap-2.5 cursor-pointer text-xs font-semibold text-slate-800">
                  <input type="checkbox" id="member_${i}_same_as_leader" class="w-4 h-4 accent-emerald-600 rounded" ${data.sameAsLeader ? 'checked' : ''} onchange="toggleMemberSameAsLeader(${i}, this.checked)" />
                  <span>Same College, State &amp; City as Team Leader</span>
                </label>
                <span id="member_${i}_sync_badge" class="${data.sameAsLeader ? '' : 'hidden '}text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">SYNCED WITH LEADER</span>
              </div>

              <!-- Name & Age -->
              <div class="reg-form-row two-col">
                <div class="reg-field-group">
                  <label for="member_${i}_name" class="reg-label">
                    <span>Full Name</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-user reg-input-icon"></i>
                    <input type="text" id="member_${i}_name" class="reg-input" placeholder="Operative full name" value="${escapeHtml(data.name || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_name">Full name is required</span>
                </div>

                <div class="reg-field-group">
                  <label for="member_${i}_age" class="reg-label">
                    <span>Age</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-id-card reg-input-icon"></i>
                    <input type="number" id="member_${i}_age" class="reg-input" placeholder="e.g. 20" min="15" max="65" value="${escapeHtml(data.age || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_age">Enter valid age (15-65)</span>
                </div>
              </div>

              <!-- College & Year -->
              <div class="reg-form-row two-col">
                <div class="reg-field-group">
                  <label for="member_${i}_college" class="reg-label">
                    <span>College / University</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-university reg-input-icon"></i>
                    <input type="text" id="member_${i}_college" class="reg-input" placeholder="College name" value="${escapeHtml(data.college || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_college">Enter college name</span>
                </div>

                <div class="reg-field-group">
                  <label for="member_${i}_year" class="reg-label">
                    <span>Year of Study</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-graduation-cap reg-input-icon"></i>
                    <select id="member_${i}_year" class="reg-select">
                      <option value="1st Year" ${data.year === '1st Year' ? 'selected' : ''}>1st Year</option>
                      <option value="2nd Year" ${data.year === '2nd Year' ? 'selected' : ''}>2nd Year</option>
                      <option value="3rd Year" ${!data.year || data.year === '3rd Year' ? 'selected' : ''}>3rd Year</option>
                      <option value="4th Year" ${data.year === '4th Year' ? 'selected' : ''}>4th Year</option>
                      <option value="Postgraduate" ${data.year === 'Postgraduate' ? 'selected' : ''}>Postgraduate</option>
                    </select>
                  </div>
                </div>
              </div>

              <!-- State & City -->
              <div class="reg-form-row two-col">
                <div class="reg-field-group">
                  <label for="member_${i}_state" class="reg-label">
                    <span>State</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-map-location-dot reg-input-icon"></i>
                    <select id="member_${i}_state" class="reg-select" required>
                      <option value="" disabled ${!data.state ? 'selected' : ''}>Select State</option>
                      <option value="Tamil Nadu" ${data.state === 'Tamil Nadu' ? 'selected' : ''}>Tamil Nadu</option>
                      <option value="Andhra Pradesh" ${data.state === 'Andhra Pradesh' ? 'selected' : ''}>Andhra Pradesh</option>
                      <option value="Telangana" ${data.state === 'Telangana' ? 'selected' : ''}>Telangana</option>
                      <option value="Karnataka" ${data.state === 'Karnataka' ? 'selected' : ''}>Karnataka</option>
                      <option value="Kerala" ${data.state === 'Kerala' ? 'selected' : ''}>Kerala</option>
                      <option value="Maharashtra" ${data.state === 'Maharashtra' ? 'selected' : ''}>Maharashtra</option>
                      <option value="Delhi" ${data.state === 'Delhi' ? 'selected' : ''}>Delhi</option>
                      <option value="Gujarat" ${data.state === 'Gujarat' ? 'selected' : ''}>Gujarat</option>
                      <option value="Uttar Pradesh" ${data.state === 'Uttar Pradesh' ? 'selected' : ''}>Uttar Pradesh</option>
                      <option value="West Bengal" ${data.state === 'West Bengal' ? 'selected' : ''}>West Bengal</option>
                      <option value="Rajasthan" ${data.state === 'Rajasthan' ? 'selected' : ''}>Rajasthan</option>
                      <option value="Madhya Pradesh" ${data.state === 'Madhya Pradesh' ? 'selected' : ''}>Madhya Pradesh</option>
                      <option value="Punjab" ${data.state === 'Punjab' ? 'selected' : ''}>Punjab</option>
                      <option value="Other" ${data.state === 'Other' ? 'selected' : ''}>Other Indian State / UT</option>
                    </select>
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_state">Select state</span>
                </div>

                <div class="reg-field-group">
                  <label for="member_${i}_city" class="reg-label">
                    <span>City</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-city reg-input-icon"></i>
                    <input type="text" id="member_${i}_city" class="reg-input" placeholder="City" value="${escapeHtml(data.city || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_city">Enter city</span>
                </div>
              </div>

              <!-- Email & Phone -->
              <div class="reg-form-row two-col">
                <div class="reg-field-group">
                  <label for="member_${i}_email" class="reg-label">
                    <span>Email Address</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-envelope reg-input-icon"></i>
                    <input type="email" id="member_${i}_email" class="reg-input" placeholder="member@domain.com" value="${escapeHtml(data.email || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_email">Valid email is required</span>
                </div>

                <div class="reg-field-group">
                  <label for="member_${i}_phone" class="reg-label">
                    <span>Phone / WhatsApp Number</span> <span class="req">*</span>
                  </label>
                  <div class="reg-input-wrap">
                    <i class="fas fa-phone reg-input-icon"></i>
                    <input type="tel" id="member_${i}_phone" class="reg-input" placeholder="10-digit mobile" maxlength="10" value="${escapeHtml(data.phone || '')}" required autocomplete="off" />
                  </div>
                  <span class="reg-error-msg" id="err-member_${i}_phone">Valid 10-digit phone number is required</span>
                </div>
              </div>

            </div>`;
        }

        container.innerHTML = html;

        for (let i = 2; i <= totalSize; i++) {
            const idx = i - 2;
            if (squadMembersData[idx] && squadMembersData[idx].sameAsLeader) {
                applyLeaderOrgToMember(i, true);
            }
            const nameEl = document.getElementById(`member_${i}_name`);
            if (nameEl) {
                nameEl.addEventListener('input', function () {
                    const labelEl = document.getElementById(`tech-member-label-${i}`);
                    if (labelEl) {
                        const val = this.value.trim();
                        labelEl.textContent = val ? `Participant #${i}: ${val} (Squad Member)` : `Participant #${i} (Squad Member)`;
                    }
                });
            }
        }

        renderTechReadinessDeclarations(totalSize);
    }

    function applyLeaderOrgToMember(memberNum, synced) {
        const idx = memberNum - 2;
        if (!squadMembersData[idx]) return;
        squadMembersData[idx].sameAsLeader = Boolean(synced);

        const colEl = document.getElementById(`member_${memberNum}_college`);
        const stEl = document.getElementById(`member_${memberNum}_state`);
        const cityEl = document.getElementById(`member_${memberNum}_city`);
        const badgeEl = document.getElementById(`member_${memberNum}_sync_badge`);

        if (synced) {
            const leaderCollege = document.getElementById('leaderCollege')?.value.trim() || '';
            const leaderState = document.getElementById('leaderState')?.value || '';
            const leaderCity = document.getElementById('leaderCity')?.value.trim() || '';

            squadMembersData[idx].college = leaderCollege;
            squadMembersData[idx].state = leaderState;
            squadMembersData[idx].city = leaderCity;

            if (colEl) { colEl.value = leaderCollege; colEl.readOnly = true; colEl.classList.add('bg-slate-50'); clearFieldError(`member_${memberNum}_college`); }
            if (stEl) { stEl.value = leaderState; stEl.disabled = true; stEl.classList.add('bg-slate-50'); clearFieldError(`member_${memberNum}_state`); }
            if (cityEl) { cityEl.value = leaderCity; cityEl.readOnly = true; cityEl.classList.add('bg-slate-50'); clearFieldError(`member_${memberNum}_city`); }
            if (badgeEl) badgeEl.classList.remove('hidden');
        } else {
            if (colEl) { colEl.readOnly = false; colEl.classList.remove('bg-slate-50'); }
            if (stEl) { stEl.disabled = false; stEl.classList.remove('bg-slate-50'); }
            if (cityEl) { cityEl.readOnly = false; cityEl.classList.remove('bg-slate-50'); }
            if (badgeEl) badgeEl.classList.add('hidden');
        }
    }

    window.toggleMemberSameAsLeader = function (memberNum, checked) {
        applyLeaderOrgToMember(memberNum, Boolean(checked));
    };

    function syncSameAsLeaderMembers() {
        for (let i = 2; i <= selectedTeamSize; i++) {
            const cb = document.getElementById(`member_${i}_same_as_leader`);
            if (cb && cb.checked) {
                applyLeaderOrgToMember(i, true);
            }
        }
    }

    function renderTechReadinessDeclarations(totalSize) {
        const techContainer = document.getElementById('tech-readiness-participants-container');
        if (!techContainer) return;

        const leaderName = document.getElementById('leaderName')?.value.trim();
        const leaderTitle = leaderName ? `Participant #1: ${leaderName} (Team Leader)` : 'Participant #1 (Team Leader)';

        let cardsHtml = buildTechParticipantCardHtml({
            prefix: 'leader',
            title: leaderTitle,
            badge: 'TEAM LEADER',
            laptopChecked: Boolean(leaderTechAck.laptopAck),
            internetChecked: Boolean(leaderTechAck.internetAck)
        });

        for (let i = 2; i <= totalSize; i++) {
            const idx = i - 2;
            const m = squadMembersData[idx] || {};
            const mName = (document.getElementById(`member_${i}_name`)?.value.trim() || m.name || '').trim();
            const mTitle = mName ? `Participant #${i}: ${mName} (Squad Member)` : `Participant #${i} (Squad Member)`;

            cardsHtml += buildTechParticipantCardHtml({
                prefix: `member_${i}`,
                title: mTitle,
                badge: `MEMBER #${i}`,
                labelId: `tech-member-label-${i}`,
                laptopChecked: Boolean(m.laptopAck),
                internetChecked: Boolean(m.internetAck)
            });
        }

        techContainer.innerHTML = cardsHtml;
    }

    function buildTechParticipantCardHtml({ prefix, title, badge, labelId, laptopChecked, internetChecked }) {
        return `
        <div class="p-4 bg-white border border-slate-200 rounded-xl shadow-2xs" id="tech_card_${prefix}">
          <div class="flex items-center justify-between gap-2 pb-2.5 mb-3 border-b border-slate-100">
            <span class="text-xs font-bold text-slate-900" ${labelId ? `id="${labelId}"` : ''}>${escapeHtml(title)}</span>
            <span class="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">${escapeHtml(badge)}</span>
          </div>

          <div class="space-y-2.5">
            <label for="${prefix}_tech_laptop" class="flex items-start gap-2.5 cursor-pointer select-none group">
              <input type="checkbox" id="${prefix}_tech_laptop" class="reg-consent-checkbox mt-0.5 flex-shrink-0" ${laptopChecked ? 'checked' : ''} onchange="handleTechAckChange('${prefix}', 'laptop', this.checked)" />
              <span class="text-xs text-slate-700 leading-relaxed">
                <strong class="text-slate-900">Declaration 1 — Personal Laptop:</strong> I confirm that I will bring my own functional laptop and charger for the XPLOITX 2027 National Offline CTF. <span class="req">*</span>
              </span>
            </label>
            <span class="reg-error-msg" id="err-${prefix}_tech_laptop" style="margin-left: 26px;">Personal Laptop confirmation is required for this participant</span>

            <label for="${prefix}_tech_internet" class="flex items-start gap-2.5 cursor-pointer select-none group">
              <input type="checkbox" id="${prefix}_tech_internet" class="reg-consent-checkbox mt-0.5 flex-shrink-0" ${internetChecked ? 'checked' : ''} onchange="handleTechAckChange('${prefix}', 'internet', this.checked)" />
              <span class="text-xs text-slate-700 leading-relaxed">
                <strong class="text-slate-900">Declaration 2 — Internet Connectivity:</strong> I understand that the college network is not suitable or guaranteed for CTF activities. I will arrange my own reliable internet connection, preferably through a personal mobile hotspot with sufficient data. <span class="req">*</span>
              </span>
            </label>
            <span class="reg-error-msg" id="err-${prefix}_tech_internet" style="margin-left: 26px;">Internet Connectivity confirmation is required for this participant</span>
          </div>
        </div>`;
    }

    window.handleTechAckChange = function (prefix, kind, isChecked) {
        if (prefix === 'leader') {
            if (kind === 'laptop') leaderTechAck.laptopAck = Boolean(isChecked);
            if (kind === 'internet') leaderTechAck.internetAck = Boolean(isChecked);
        } else if (prefix.startsWith('member_')) {
            const num = parseInt(prefix.replace('member_', ''), 10);
            const idx = num - 2;
            if (!squadMembersData[idx]) squadMembersData[idx] = {};
            if (kind === 'laptop') squadMembersData[idx].laptopAck = Boolean(isChecked);
            if (kind === 'internet') squadMembersData[idx].internetAck = Boolean(isChecked);
        }
        clearFieldError(`${prefix}_tech_${kind}`);
    };

    // ==========================================
    // STAGE 4: REVIEW & PAYMENT POPULATION
    // ==========================================

    function populateReviewSummary() {
        syncCurrentSquadInputs();

        // Team Leader summary
        const teamName = document.getElementById('teamName')?.value.trim() || '-';
        const leaderName = document.getElementById('leaderName')?.value.trim() || '-';
        const leaderAge = document.getElementById('leaderAge')?.value.trim() || '-';
        const leaderYear = document.getElementById('leaderYear')?.value || '-';
        const leaderEmail = document.getElementById('leaderEmail')?.value.trim() || '-';
        const leaderPhone = document.getElementById('leaderPhone')?.value.trim() || '-';
        const leaderCollege = document.getElementById('leaderCollege')?.value.trim() || '-';
        const leaderState = document.getElementById('leaderState')?.value || '';
        const leaderCity = document.getElementById('leaderCity')?.value.trim() || '';

        document.getElementById('rev-team-name').textContent = teamName;
        document.getElementById('rev-leader-name').textContent = leaderName;
        document.getElementById('rev-leader-age-year').textContent = `${leaderAge} yrs • ${leaderYear}`;
        document.getElementById('rev-leader-email').textContent = `${leaderEmail} (Verified)`;
        if (document.getElementById('rev-leader-phone')) {
            document.getElementById('rev-leader-phone').textContent = leaderPhone;
        }
        document.getElementById('rev-leader-college').textContent = leaderCollege;
        document.getElementById('rev-leader-location').textContent = `${leaderCity}, ${leaderState}`;

        // Squad Roster summary
        const squadRosterEl = document.getElementById('rev-squad-roster');
        if (squadRosterEl) {
            const leaderTechBadge = (leaderTechAck.laptopAck && leaderTechAck.internetAck)
                ? '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded"><i class="fas fa-laptop-code"></i> Laptop &amp; Internet Confirmed</span>'
                : '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">Pending Readiness Ack</span>';

            let rosterHtml = `
            <div class="p-3 bg-emerald-50/40 rounded-xl border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div class="font-bold text-slate-900">#1 (Leader): ${escapeHtml(leaderName)}</div>
                <div class="text-[11px] text-slate-500 mt-0.5">${leaderTechBadge}</div>
              </div>
              <div class="text-[11px] font-mono text-slate-600 sm:text-right">
                <div>${escapeHtml(leaderEmail)}</div>
                ${leaderPhone && leaderPhone !== '-' ? `<div class="text-slate-500 font-sans"><i class="fas fa-phone text-[10px] text-emerald-600"></i> ${escapeHtml(leaderPhone)}</div>` : ''}
              </div>
            </div>`;

            for (let i = 2; i <= selectedTeamSize; i++) {
                const idx = i - 2;
                const m = squadMembersData[idx] || {};
                const memTechBadge = (m.laptopAck && m.internetAck)
                    ? '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded"><i class="fas fa-laptop-code"></i> Laptop &amp; Internet Confirmed</span>'
                    : '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">Pending Readiness Ack</span>';
                rosterHtml += `
                <div class="p-3 bg-slate-50 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div class="font-bold text-slate-900">#${i}: ${escapeHtml(m.name || 'Operative')} (${escapeHtml(m.age || '-')} yrs • ${escapeHtml(m.year || '')})</div>
                    <div class="text-[11px] text-slate-500">${escapeHtml(m.college || '')} • ${escapeHtml(m.city || '')}, ${escapeHtml(m.state || '')}</div>
                    <div class="mt-1">${memTechBadge}</div>
                  </div>
                  <div class="text-[11px] font-mono text-slate-600 sm:text-right">
                    <div>${escapeHtml(m.email || '')}</div>
                    ${m.phone ? `<div class="text-slate-500 font-sans"><i class="fas fa-phone text-[10px] text-slate-400"></i> ${escapeHtml(m.phone)}</div>` : ''}
                  </div>
                </div>`;
            }
            squadRosterEl.innerHTML = rosterHtml;
        }

        // Pricing Calculation (Authoritative Package Pricing)
        const totalFee = NATIONAL_PACKAGE_PRICING[selectedTeamSize] || (selectedTeamSize * 150);
        if (document.getElementById('rev-fee-breakdown')) {
            document.getElementById('rev-fee-breakdown').textContent = `₹150 × ${selectedTeamSize} Member${selectedTeamSize > 1 ? 's' : ''} = ₹${totalFee} Total`;
        }
        if (document.getElementById('rev-total-fee')) {
            document.getElementById('rev-total-fee').textContent = `₹${totalFee}`;
        }

        // Skyra Creations Style Dynamic Reference & NPCI Intent URI
        const teamNameVal = (document.getElementById('teamName')?.value || 'TEAM').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
        const randRef = Date.now().toString(36).toUpperCase() + Math.floor(1000 + Math.random() * 9000);
        const dynamicRef = `XP-${teamNameVal || '2027'}-${randRef}`;
        const dynamicRefEl = document.getElementById('dynamic-tx-ref');
        if (dynamicRefEl) dynamicRefEl.textContent = dynamicRef;

        const upiParams = new URLSearchParams({
            pa: '8122079494@pthdfc',
            pn: 'XploitX 2027 CTF',
            am: Number(totalFee).toFixed(2),
            cu: 'INR',
            tn: `XPLOITX 2027 Registration - ${teamNameVal || 'National'}`,
            tr: dynamicRef
        });
        const upiUri = `upi://pay?${upiParams.toString()}`;
        const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&ecc=H&data=${encodeURIComponent(upiUri)}`;

        const qrImg = document.getElementById('qr-code-img');
        const qrLink = document.getElementById('qr-code-link');
        const qrTitle = document.getElementById('dynamic-qr-title');

        if (qrImg) qrImg.src = qrUrl;
        if (qrLink) qrLink.href = upiUri;
        if (qrTitle) qrTitle.textContent = `DYNAMIC NPCI QR (₹${totalFee})`;

        // Store active intent parameters for 1-tap checkout
        window.activeUpiUri = upiUri;
        window.activeUpiTotal = totalFee;
    }

    // Skyra Creations Style 1-Tap UPI Intent Launch Handler
    window.triggerUpiApp = function (appType) {
        const baseUri = window.activeUpiUri || `upi://pay?pa=8122079494@pthdfc&pn=XploitX%202027%20CTF&am=300.00&cu=INR`;
        const total = window.activeUpiTotal || 300;
        let targetUri = baseUri;
        let appName = 'UPI App';

        if (appType === 'gpay') {
            appName = 'Google Pay';
            targetUri = baseUri.replace('upi://pay', 'tez://upi/pay');
        } else if (appType === 'phonepe') {
            appName = 'PhonePe';
            targetUri = baseUri.replace('upi://pay', 'phonepe://pay');
        } else if (appType === 'paytm') {
            appName = 'Paytm';
            targetUri = baseUri.replace('upi://pay', 'paytmmp://pay');
        } else if (appType === 'bhim') {
            appName = 'BHIM';
            targetUri = baseUri.replace('upi://pay', 'bhim://pay');
        } else {
            appName = 'Default UPI App';
            targetUri = baseUri;
        }

        const feedbackBox = document.getElementById('upi-intent-feedback');
        const feedbackText = document.getElementById('upi-intent-feedback-text');
        if (feedbackBox && feedbackText) {
            feedbackText.textContent = `Initiating ${appName} with exact amount ₹${total}. If the app does not launch automatically, please scan the dynamic QR code above.`;
            feedbackBox.classList.remove('hidden');
            setTimeout(() => feedbackBox.classList.add('hidden'), 8000);
        }

        window.location.href = targetUri;
    };

    // Skyra Creations Style Beneficiary Copy
    window.copyUpiId = function () {
        const upiId = '8122079494@pthdfc';
        navigator.clipboard.writeText(upiId).then(() => {
            const btnText = document.getElementById('copy-upi-text');
            const btnIcon = document.getElementById('copy-upi-icon');
            if (btnText) btnText.textContent = 'COPIED!';
            if (btnIcon) btnIcon.className = 'fas fa-check text-xs text-emerald-400';
            setTimeout(() => {
                if (btnText) btnText.textContent = 'COPY';
                if (btnIcon) btnIcon.className = 'fas fa-copy text-xs text-slate-300';
            }, 2500);
        }).catch(() => {
            showAlertBanner('error', 'Failed to copy UPI ID. Please copy manually: 8122079494@pthdfc');
        });
    };

    window.handlePaymentFileSelect = function (input) {
        if (!input.files || input.files.length === 0) return;
        const file = input.files[0];

        if (file.size <= 0) {
            showAlertBanner('error', 'Uploaded file is empty. Please select a genuine receipt image or PDF.');
            removePaymentProof();
            setFieldError('paymentProof', 'Uploaded file cannot be empty');
            return;
        }

        // Validate file extension & MIME type
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
        const extMatch = /\.(jpg|jpeg|png|webp|pdf)$/i.test(file.name || '');
        if (!allowedTypes.includes(file.type) || !extMatch) {
            showAlertBanner('error', 'Only JPG, PNG, WebP images or clean PDF payment proofs are accepted.');
            removePaymentProof();
            setFieldError('paymentProof', 'Unsupported file type');
            return;
        }

        // Validate size (< 5MB)
        if (file.size > 5 * 1024 * 1024) {
            showAlertBanner('error', 'Payment proof must be less than 5 MB.');
            removePaymentProof();
            setFieldError('paymentProof', 'File exceeds 5 MB limit');
            return;
        }

        uploadedPaymentFile = file;
        const reader = new FileReader();
        reader.onload = function (e) {
            uploadedPaymentBase64 = e.target.result;
            const dropzoneText = document.getElementById('dropzone-text');
            const dropzoneIcon = document.getElementById('dropzone-icon');
            const actionsEl = document.getElementById('proof-file-actions');
            if (dropzoneText) dropzoneText.textContent = `✓ Selected: ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
            if (dropzoneIcon) dropzoneIcon.className = 'fas fa-circle-check text-2xl text-emerald-600';
            if (actionsEl) actionsEl.classList.remove('hidden');
            clearFieldError('paymentProof');
        };
        reader.readAsDataURL(file);
    };

    window.removePaymentProof = function () {
        const input = document.getElementById('paymentProof');
        const dropzoneText = document.getElementById('dropzone-text');
        const dropzoneIcon = document.getElementById('dropzone-icon');
        const actionsEl = document.getElementById('proof-file-actions');
        if (input) input.value = '';
        uploadedPaymentFile = null;
        uploadedPaymentBase64 = '';
        if (dropzoneText) dropzoneText.textContent = 'Click or Drag & Drop Receipt';
        if (dropzoneIcon) dropzoneIcon.className = 'fas fa-cloud-arrow-up text-2xl text-slate-400';
        if (actionsEl) actionsEl.classList.add('hidden');
    };

    let isSubmittingRegistration = false;

    // ==========================================
    // STAGE 4 SUBMIT -> STAGE 5 CONFIRMATION
    // ==========================================

    window.handleFinalSubmit = async function () {
        if (isSubmittingRegistration) return;
        hideAlertBanner();

        // Validate UTR Number
        const utrInput = document.getElementById('utrNumber');
        const utrVal = utrInput ? utrInput.value.trim() : '';
        if (!/^[A-Za-z0-9._-]{6,64}$/.test(utrVal) || ['FREE_ENTRY', 'FREE_PASS', 'NOT_PROVIDED'].includes(utrVal.toUpperCase())) {
            setFieldError('utrNumber', 'Please enter a valid UPI Transaction / UTR ID (6-64 alphanumeric characters)');
            utrInput?.focus();
            showAlertBanner('error', 'Please enter your valid UPI Transaction ID / UTR number.');
            return;
        }
        clearFieldError('utrNumber');

        const fileEl = document.getElementById('paymentProof');
        const activeFile = uploadedPaymentFile || (fileEl && fileEl.files && fileEl.files[0]) || null;
        if (!activeFile) {
            setFieldError('paymentProof', 'Payment receipt screenshot (PNG/JPG/WebP/PDF) is required');
            showAlertBanner('error', 'Please attach your UPI payment confirmation screenshot before submitting.');
            return;
        }
        clearFieldError('paymentProof');

        syncCurrentSquadInputs();

        // Double-check every participant completed both technical readiness declarations before submission
        if (!leaderTechAck.laptopAck || !leaderTechAck.internetAck) {
            showAlertBanner('error', 'Team Leader must accept both Personal Laptop and Internet Connectivity declarations in Stage 3.');
            return;
        }
        for (let i = 2; i <= selectedTeamSize; i++) {
            const m = squadMembersData[i - 2] || {};
            if (!m.laptopAck || !m.internetAck) {
                showAlertBanner('error', `Participant #${i} (${m.name || 'Squad Member'}) must individually accept both Personal Laptop and Internet Connectivity declarations in Stage 3.`);
                return;
            }
        }

        // Ensure CAPTCHA answer is still populated (e.g. if a previous 4xx error refreshed the single-use challenge)
        const stage4Box = document.getElementById('stage4-captcha-box');
        const capAnsInput = document.getElementById('captchaAnswer');
        const capAnsCurrent = capAnsInput ? capAnsInput.value.trim() : '';
        if (!capAnsCurrent) {
            const stage4AnsEl = document.getElementById('stage4CaptchaAnswer');
            const stage4AnsVal = stage4AnsEl ? stage4AnsEl.value.trim() : '';
            if (stage4AnsVal && capAnsInput) {
                capAnsInput.value = stage4AnsVal;
            } else {
                if (stage4Box) stage4Box.classList.remove('hidden');
                showAlertBanner('error', 'Please solve the refreshed security check question below before submitting.');
                stage4AnsEl?.focus();
                return;
            }
        }

        const submitBtn = document.getElementById('submit-btn');
        isSubmittingRegistration = true;
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> TRANSMITTING REGISTRATION...';
        }

        const leaderEmail = document.getElementById('leaderEmail')?.value.trim().toLowerCase();
        const leaderPhone = document.getElementById('leaderPhone')?.value.replace(/\D/g, '').slice(-10) || '';
        const leaderStateVal = document.getElementById('leaderState')?.value || 'Tamil Nadu';
        const leaderCityVal = document.getElementById('leaderCity')?.value.trim() || 'Chennai';

        const membersPayload = [
            {
                name: document.getElementById('leaderName')?.value.trim(),
                role: 'LEADER',
                email: leaderEmail,
                phone: leaderPhone,
                whatsapp: leaderPhone,
                sameAsLeader: false,
                college: document.getElementById('leaderCollege')?.value.trim(),
                department: 'Cyber Security',
                year: document.getElementById('leaderYear')?.value || '3rd Year',
                age: document.getElementById('leaderAge')?.value.trim(),
                state: leaderStateVal,
                district: leaderCityVal,
                country: 'India',
                laptopAck: Boolean(leaderTechAck.laptopAck),
                internetAck: Boolean(leaderTechAck.internetAck)
            }
        ];

        for (let i = 2; i <= selectedTeamSize; i++) {
            const m = squadMembersData[i - 2];
            const mPhone = (m.phone || '').replace(/\D/g, '').slice(-10) || '';
            membersPayload.push({
                name: m.name,
                role: 'MEMBER',
                email: m.email,
                phone: mPhone,
                whatsapp: mPhone,
                sameAsLeader: Boolean(m.sameAsLeader),
                college: m.college,
                department: 'Cyber Security',
                year: m.year,
                age: m.age,
                state: m.state,
                district: m.city,
                country: 'India',
                laptopAck: Boolean(m.laptopAck),
                internetAck: Boolean(m.internetAck)
            });
        }

        const totalFee = NATIONAL_PACKAGE_PRICING[selectedTeamSize] || (selectedTeamSize * 150);
        const emailToken = emailVerificationToken || sessionStorage.getItem('xploitx_email_token') || '';
        const phoneToken = phoneVerificationToken || sessionStorage.getItem('xploitx_phone_token') || '';

        const formData = new FormData();
        formData.append('teamName', document.getElementById('teamName')?.value.trim() || '');
        formData.append('email', leaderEmail);
        formData.append('event', 'XPLOITX 2027 National CTF');
        formData.append('participationType', 'offline');
        formData.append('day', 'Day 1 & 2');
        formData.append('utrNumber', utrVal);
        formData.append('members', JSON.stringify(membersPayload));
        formData.append('captchaToken', document.getElementById('captchaToken')?.value || '');
        formData.append('captchaAnswer', document.getElementById('captchaAnswer')?.value.trim() || '');
        formData.append('emailVerificationToken', emailToken);
        if (phoneToken) formData.append('phoneVerificationToken', phoneToken);
        if (draftToken) formData.append('draftToken', draftToken);
        formData.append('idempotencyKey', registrationIdempotencyKey);
        formData.append('paymentProof', activeFile);

        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/register-with-payment`, {
                method: 'POST',
                headers: {
                    'x-email-verification-token': emailToken,
                    'x-idempotency-key': registrationIdempotencyKey
                },
                body: formData
            });

            const data = await res.json();
            if (res.ok && data.success) {
                localStorage.removeItem('xploitx_reg_draft');
                sessionStorage.removeItem('xploitx_email_token');
                sessionStorage.removeItem('xploitx_phone_token');

                if (document.getElementById('conf-team-id')) document.getElementById('conf-team-id').textContent = data.teamId;
                if (document.getElementById('conf-team-id-text')) document.getElementById('conf-team-id-text').textContent = data.teamId;
                if (document.getElementById('conf-team-name')) document.getElementById('conf-team-name').textContent = data.teamName || document.getElementById('teamName')?.value.trim();
                if (document.getElementById('conf-team-members')) document.getElementById('conf-team-members').textContent = `${data.memberCount || membersPayload.length} Operative${membersPayload.length > 1 ? 's' : ''}`;
                if (document.getElementById('conf-amount-paid')) document.getElementById('conf-amount-paid').textContent = `₹${data.amountInr !== undefined ? data.amountInr : totalFee}`;
                if (document.getElementById('conf-portal-link')) document.getElementById('conf-portal-link').href = `portal.html?teamId=${encodeURIComponent(data.teamId)}`;

                if (document.getElementById('stage4-captcha-box')) {
                    document.getElementById('stage4-captcha-box').classList.add('hidden');
                }
                updateUIForStep(5);
                window.scrollTo({ top: 100, behavior: 'smooth' });
            } else {
                isSubmittingRegistration = false;
                showAlertBanner('error', data.error || 'Registration submission failed. Please verify your details.');
                // Refresh single-use CAPTCHA only on 4xx client/validation failures; 5xx/503 aborted before consuming the CAPTCHA
                if (res.status < 500) {
                    const capAnsEl = document.getElementById('captchaAnswer');
                    if (capAnsEl) capAnsEl.value = '';
                    const stage4AnsEl = document.getElementById('stage4CaptchaAnswer');
                    if (stage4AnsEl) stage4AnsEl.value = '';
                    await fetchCaptchaChallenge();
                    if (stage4Box) stage4Box.classList.remove('hidden');
                }
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="fas fa-shield-halved"></i> CONFIRM &amp; COMPLETE REGISTRATION';
                }
            }
        } catch (err) {
            isSubmittingRegistration = false;
            showAlertBanner('error', 'Network error while submitting registration. Please check your connection.');
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-shield-halved"></i> CONFIRM &amp; COMPLETE REGISTRATION';
            }
        }
    };

    window.copyTeamId = function () {
        const teamId = document.getElementById('conf-team-id')?.textContent.trim();
        if (!teamId) return;

        navigator.clipboard.writeText(teamId).then(() => {
            const btnText = document.getElementById('copy-btn-text');
            if (btnText) btnText.textContent = 'Copied!';
            setTimeout(() => {
                if (btnText) btnText.textContent = 'Copy ID';
            }, 2000);
        }).catch(() => {
            // Fallback for older browsers
            const textArea = document.createElement('textarea');
            textArea.value = teamId;
            document.body.appendChild(textArea);
            textArea.select();
            document.execCommand('copy');
            document.body.removeChild(textArea);
            const btnText = document.getElementById('copy-btn-text');
            if (btnText) btnText.textContent = 'Copied!';
            setTimeout(() => {
                if (btnText) btnText.textContent = 'Copy ID';
            }, 2000);
        });
    };

    // ==========================================
    // STEP VALIDATIONS
    // ==========================================

    async function validateStep(step) {
        hideAlertBanner();

        if (step === 1) {
            let isValid = true;

            // 1. Team Name
            const teamNameInput = document.getElementById('teamName');
            const teamNameVal = teamNameInput ? teamNameInput.value.trim() : '';
            if (teamNameVal.length < 2 || teamNameVal.length > 64) {
                setFieldError('teamName', 'Team name must be between 2 and 64 characters');
                isValid = false;
            } else if (!/^[a-zA-Z0-9 _.,'()-]+$/.test(teamNameVal)) {
                setFieldError('teamName', 'Team name contains unsupported special characters');
                isValid = false;
            } else {
                clearFieldError('teamName');
            }

            // 2. Leader Name
            const leaderNameInput = document.getElementById('leaderName');
            const leaderNameVal = leaderNameInput ? leaderNameInput.value.trim() : '';
            if (leaderNameVal.length < 2 || leaderNameVal.length > 80) {
                setFieldError('leaderName', 'Leader full name must be between 2 and 80 characters');
                isValid = false;
            } else if (!/^[a-zA-Z0-9 .,'()/-]+$/.test(leaderNameVal)) {
                setFieldError('leaderName', 'Leader full name contains unsupported characters');
                isValid = false;
            } else {
                clearFieldError('leaderName');
            }

            // 3. Leader Age
            const leaderAgeInput = document.getElementById('leaderAge');
            const leaderAgeVal = parseInt(leaderAgeInput ? leaderAgeInput.value.trim() : '', 10);
            if (isNaN(leaderAgeVal) || leaderAgeVal < 15 || leaderAgeVal > 65) {
                setFieldError('leaderAge', 'Please enter a valid age between 15 and 65');
                isValid = false;
            } else {
                clearFieldError('leaderAge');
            }

            // 4. College Name
            const leaderCollegeInput = document.getElementById('leaderCollege');
            const leaderCollegeVal = leaderCollegeInput ? leaderCollegeInput.value.trim() : '';
            if (leaderCollegeVal.length < 3 || leaderCollegeVal.length > 160) {
                setFieldError('leaderCollege', 'Please enter your college name (3-160 characters)');
                isValid = false;
            } else {
                clearFieldError('leaderCollege');
            }

            // 5. State & City
            const leaderStateInput = document.getElementById('leaderState');
            if (!leaderStateInput || !leaderStateInput.value) {
                setFieldError('leaderState', 'Please select your state');
                isValid = false;
            } else {
                clearFieldError('leaderState');
            }

            const leaderCityInput = document.getElementById('leaderCity');
            if (!leaderCityInput || leaderCityInput.value.trim().length < 2) {
                setFieldError('leaderCity', 'Please enter your city');
                isValid = false;
            } else {
                clearFieldError('leaderCity');
            }

            // 6. Email Verification
            const leaderEmailInput = document.getElementById('leaderEmail');
            const leaderEmailVal = leaderEmailInput ? leaderEmailInput.value.trim().toLowerCase() : '';
            if (!validateEmailFormat(leaderEmailVal)) {
                setFieldError('leaderEmail', 'Please enter a valid email address');
                isValid = false;
            } else if (!isEmailVerified) {
                setFieldError('leaderEmail', 'Please verify your email address via the OTP code sent');
                isValid = false;
            } else {
                clearFieldError('leaderEmail');
            }

            // 6.5. Leader Phone Number
            const leaderPhoneInput = document.getElementById('leaderPhone');
            const leaderPhoneClean = leaderPhoneInput ? leaderPhoneInput.value.replace(/\D/g, '').slice(-10) : '';
            if (!/^[6-9]\d{9}$/.test(leaderPhoneClean)) {
                setFieldError('leaderPhone', 'Please enter a valid 10-digit Indian mobile number');
                isValid = false;
            } else if (phoneOtpRequired && !isPhoneVerified) {
                setFieldError('leaderPhone', 'Please complete SMS OTP verification for your mobile number');
                isValid = false;
            } else {
                clearFieldError('leaderPhone');
            }

            // 7. CAPTCHA Security Challenge
            const captchaAnsInput = document.getElementById('captchaAnswer');
            const captchaAnsVal = captchaAnsInput ? captchaAnsInput.value.trim() : '';
            if (!captchaAnsVal) {
                setFieldError('captchaAnswer', 'Please solve the anti-bot security question to proceed');
                isValid = false;
            } else {
                clearFieldError('captchaAnswer');
            }

            if (!isValid) {
                showAlertBanner('error', 'Please resolve the highlighted fields and complete security verification.');
            }
            return isValid;
        }

        if (step === 2) {
            if (!termsAccepted) {
                setFieldError('termsConsent', 'You must read and accept the terms and conditions to proceed');
                showAlertBanner('error', 'Please scroll to the end of the terms and check the agreement box.');
                return false;
            }
            clearFieldError('termsConsent');
            return true;
        }

        if (step === 3) {
            syncCurrentSquadInputs();
            let isValid = true;
            let firstErrorField = null;
            let firstErrorMsg = '';

            const leaderCollegeVal = document.getElementById('leaderCollege')?.value.trim() || '';
            const leaderStateVal = document.getElementById('leaderState')?.value || '';
            const leaderCityVal = document.getElementById('leaderCity')?.value.trim() || '';

            if (selectedTeamSize > 1) {
                const squadEmails = new Set();
                const squadPhones = new Set();
                const leaderEmail = document.getElementById('leaderEmail')?.value.trim().toLowerCase();
                const leaderPhoneClean = (document.getElementById('leaderPhone')?.value || '').replace(/\D/g, '').slice(-10);
                if (leaderEmail) squadEmails.add(leaderEmail);
                if (leaderPhoneClean) squadPhones.add(leaderPhoneClean);

                for (let i = 2; i <= selectedTeamSize; i++) {
                    const idx = i - 2;
                    const m = squadMembersData[idx] || {};

                    if (m.sameAsLeader) {
                        m.college = leaderCollegeVal;
                        m.state = leaderStateVal;
                        m.city = leaderCityVal;
                    }

                    // Name
                    if (!m.name || m.name.length < 2 || m.name.length > 80 || !/^[a-zA-Z0-9 .,'()/-]+$/.test(m.name)) {
                        setFieldError(`member_${i}_name`, `Squad Member #${i}: Valid full name is required (2-80 characters)`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_name`); firstErrorMsg = `Squad Member #${i}: Valid full name is required`; }
                    } else {
                        clearFieldError(`member_${i}_name`);
                    }

                    // Age
                    const ageNum = parseInt(m.age, 10);
                    if (isNaN(ageNum) || ageNum < 15 || ageNum > 65) {
                        setFieldError(`member_${i}_age`, `Squad Member #${i}: Valid age between 15 and 65 is required`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_age`); firstErrorMsg = `Squad Member #${i}: Valid age is required`; }
                    } else {
                        clearFieldError(`member_${i}_age`);
                    }

                    // College
                    if (!m.college || m.college.length < 2 || m.college.length > 160) {
                        setFieldError(`member_${i}_college`, `Squad Member #${i}: College name is required (2-160 characters)`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_college`); firstErrorMsg = `Squad Member #${i}: College name is required`; }
                    } else {
                        clearFieldError(`member_${i}_college`);
                    }

                    // State
                    if (!m.state) {
                        setFieldError(`member_${i}_state`, `Squad Member #${i}: Please select state`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_state`); firstErrorMsg = `Squad Member #${i}: State is required`; }
                    } else {
                        clearFieldError(`member_${i}_state`);
                    }

                    // City
                    if (!m.city || m.city.length < 2) {
                        setFieldError(`member_${i}_city`, `Squad Member #${i}: City is required`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_city`); firstErrorMsg = `Squad Member #${i}: City is required`; }
                    } else {
                        clearFieldError(`member_${i}_city`);
                    }

                    // Email
                    if (!validateEmailFormat(m.email)) {
                        setFieldError(`member_${i}_email`, `Squad Member #${i}: Valid email address is required`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_email`); firstErrorMsg = `Squad Member #${i}: Valid email address is required`; }
                    } else if (squadEmails.has(m.email)) {
                        setFieldError(`member_${i}_email`, `Squad Member #${i}: Duplicate email detected (${m.email}). Each member must have a unique email.`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_email`); firstErrorMsg = `Squad Member #${i}: Duplicate email with another squad member (${m.email})`; }
                    } else {
                        squadEmails.add(m.email);
                        clearFieldError(`member_${i}_email`);
                    }

                    // Phone Number
                    const cleanPhone = (m.phone || '').replace(/\D/g, '').slice(-10);
                    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
                        setFieldError(`member_${i}_phone`, `Squad Member #${i}: Valid 10-digit mobile number is required`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_phone`); firstErrorMsg = `Squad Member #${i}: Valid 10-digit mobile number is required`; }
                    } else if (squadPhones.has(cleanPhone)) {
                        setFieldError(`member_${i}_phone`, `Squad Member #${i}: Duplicate phone number detected (${cleanPhone}). Each member must have a unique phone number.`);
                        isValid = false;
                        if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_phone`); firstErrorMsg = `Squad Member #${i}: Duplicate phone number with another member (${cleanPhone})`; }
                    } else {
                        squadPhones.add(cleanPhone);
                        clearFieldError(`member_${i}_phone`);
                    }
                }
            }

            // Mandatory Technical Readiness Declarations (Direct DOM Check + State Check)
            const isLeaderLaptopChecked = Boolean(document.getElementById('leader_tech_laptop')?.checked || leaderTechAck.laptopAck);
            const isLeaderInternetChecked = Boolean(document.getElementById('leader_tech_internet')?.checked || leaderTechAck.internetAck);

            if (!isLeaderLaptopChecked) {
                setFieldError('leader_tech_laptop', 'Team Leader must confirm bringing their own personal laptop and charger');
                isValid = false;
                if (!firstErrorField) { firstErrorField = document.getElementById('leader_tech_laptop'); firstErrorMsg = 'Team Leader: Personal laptop confirmation required'; }
            } else {
                clearFieldError('leader_tech_laptop');
                leaderTechAck.laptopAck = true;
            }
            if (!isLeaderInternetChecked) {
                setFieldError('leader_tech_internet', 'Team Leader must confirm arranging independent internet connectivity');
                isValid = false;
                if (!firstErrorField) { firstErrorField = document.getElementById('leader_tech_internet'); firstErrorMsg = 'Team Leader: Internet connectivity confirmation required'; }
            } else {
                clearFieldError('leader_tech_internet');
                leaderTechAck.internetAck = true;
            }

            for (let i = 2; i <= selectedTeamSize; i++) {
                const idx = i - 2;
                const m = squadMembersData[idx] || {};
                const isMemLaptop = Boolean(document.getElementById(`member_${i}_tech_laptop`)?.checked || m.laptopAck);
                const isMemInternet = Boolean(document.getElementById(`member_${i}_tech_internet`)?.checked || m.internetAck);

                if (!isMemLaptop) {
                    setFieldError(`member_${i}_tech_laptop`, `Participant #${i} must confirm bringing their own personal laptop and charger`);
                    isValid = false;
                    if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_tech_laptop`); firstErrorMsg = `Participant #${i}: Laptop confirmation required`; }
                } else {
                    clearFieldError(`member_${i}_tech_laptop`);
                    m.laptopAck = true;
                }
                if (!isMemInternet) {
                    setFieldError(`member_${i}_tech_internet`, `Participant #${i} must confirm arranging independent internet connectivity`);
                    isValid = false;
                    if (!firstErrorField) { firstErrorField = document.getElementById(`member_${i}_tech_internet`); firstErrorMsg = `Participant #${i}: Internet confirmation required`; }
                } else {
                    clearFieldError(`member_${i}_tech_internet`);
                    m.internetAck = true;
                }
            }

            if (!isValid) {
                showAlertBanner('error', firstErrorMsg || 'Please complete all required squad details and technical readiness declarations.');
                if (firstErrorField) {
                    firstErrorField.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    firstErrorField.focus?.();
                }
            }
            return isValid;
        }

        return true;
    }

    // ==========================================
    // RESUMABLE DRAFTS (7-DAY RETENTION)
    // ==========================================

    function checkExistingDraft() {
        const savedDraftStr = localStorage.getItem('xploitx_reg_draft');
        if (!savedDraftStr) return;

        try {
            const draft = JSON.parse(savedDraftStr);
            const savedTime = new Date(draft.savedAt).getTime();
            const now = Date.now();
            const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

            if (now - savedTime > sevenDaysMs) {
                localStorage.removeItem('xploitx_reg_draft');
                return;
            }

            // Show draft banner
            const banner = document.getElementById('reg-draft-banner');
            const teamNameEl = document.getElementById('draft-banner-team-name');
            if (banner && teamNameEl) {
                teamNameEl.textContent = `"${draft.formData?.teamName || 'In-Progress Squad'}"`;
                banner.style.display = 'flex';
            }
        } catch (e) {
            localStorage.removeItem('xploitx_reg_draft');
        }
    }

    window.handleResumeDraft = function () {
        const savedDraftStr = localStorage.getItem('xploitx_reg_draft');
        if (!savedDraftStr) return;

        try {
            const draft = JSON.parse(savedDraftStr);
            const fd = draft.formData || {};

            draftToken = draft.draftToken || null;

            if (fd.teamName) document.getElementById('teamName').value = fd.teamName;
            if (fd.leaderName) document.getElementById('leaderName').value = fd.leaderName;
            if (fd.leaderAge) document.getElementById('leaderAge').value = fd.leaderAge;
            if (fd.leaderCollege) document.getElementById('leaderCollege').value = fd.leaderCollege;
            if (fd.leaderYear) document.getElementById('leaderYear').value = fd.leaderYear;
            if (fd.leaderState) document.getElementById('leaderState').value = fd.leaderState;
            if (fd.leaderCity) document.getElementById('leaderCity').value = fd.leaderCity;
            if (fd.leaderEmail) {
                document.getElementById('leaderEmail').value = fd.leaderEmail;
                if (fd.emailVerified) {
                    isEmailVerified = true;
                    document.getElementById('email-otp-verified-badge').style.display = 'flex';
                    document.getElementById('btn-send-email-otp').style.display = 'none';
                    document.getElementById('leaderEmail').readOnly = true;
                }
            }
            if (fd.leaderPhone && document.getElementById('leaderPhone')) {
                document.getElementById('leaderPhone').value = fd.leaderPhone;
            }

            if (fd.termsAccepted) {
                termsAccepted = true;
                termsScrolledToBottom = true;
                const termsCb = document.getElementById('termsConsent');
                if (termsCb) {
                    termsCb.disabled = false;
                    termsCb.checked = true;
                }
                const prompt = document.getElementById('terms-scroll-prompt');
                if (prompt) {
                    prompt.classList.add('completed');
                    prompt.innerHTML = '<i class="fas fa-circle-check text-emerald-600"></i><span>Terms previously accepted.</span>';
                }
            }

            if (fd.leaderTechAck) {
                leaderTechAck = {
                    laptopAck: Boolean(fd.leaderTechAck.laptopAck),
                    internetAck: Boolean(fd.leaderTechAck.internetAck)
                };
            }

            if (fd.teamSize) {
                selectTeamSize(parseInt(fd.teamSize, 10));
            }

            if (Array.isArray(fd.squadMembers)) {
                squadMembersData = fd.squadMembers;
                renderSquadMemberForms(selectedTeamSize);
            } else {
                renderTechReadinessDeclarations(selectedTeamSize);
            }

            document.getElementById('reg-draft-banner').style.display = 'none';
            showAlertBanner('success', `Draft restored! Resuming at Step ${draft.step || 1}.`);
            updateUIForStep(draft.step || 1);
        } catch (e) {
            console.error('Error resuming draft:', e);
        }
    };

    window.handleDismissDraft = function () {
        localStorage.removeItem('xploitx_reg_draft');
        const banner = document.getElementById('reg-draft-banner');
        if (banner) banner.style.display = 'none';
    };

    async function saveRegistrationDraft(syncServer = false) {
        syncCurrentSquadInputs();

        const formData = {
            teamName: document.getElementById('teamName')?.value.trim() || '',
            leaderName: document.getElementById('leaderName')?.value.trim() || '',
            leaderAge: document.getElementById('leaderAge')?.value.trim() || '',
            leaderCollege: document.getElementById('leaderCollege')?.value.trim() || '',
            leaderYear: document.getElementById('leaderYear')?.value || '',
            leaderState: document.getElementById('leaderState')?.value || '',
            leaderCity: document.getElementById('leaderCity')?.value.trim() || '',
            leaderEmail: document.getElementById('leaderEmail')?.value.trim().toLowerCase() || '',
            leaderPhone: document.getElementById('leaderPhone')?.value.trim() || '',
            emailVerified: isEmailVerified,
            phoneVerified: isPhoneVerified,
            termsAccepted: termsAccepted,
            termsAcceptedAt: termsAcceptedAt,
            leaderTechAck: leaderTechAck,
            teamSize: selectedTeamSize,
            squadMembers: squadMembersData
        };

        const draftRecord = {
            draftToken: draftToken || undefined,
            step: currentStep,
            savedAt: new Date().toISOString(),
            formData: formData
        };

        localStorage.setItem('xploitx_reg_draft', JSON.stringify(draftRecord));

        // Sync with server ONLY on explicit step navigation (avoids excessive Vercel invocations)
        if (syncServer && (formData.teamName || formData.leaderEmail)) {
            try {
                const res = await fetch(`${API_BASE_URL}/api/registration/draft`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        draftToken: draftToken,
                        track: 'offline',
                        step: currentStep,
                        formData: formData
                    })
                });
                const data = await res.json();
                if (data.draftToken) {
                    draftToken = data.draftToken;
                    draftRecord.draftToken = draftToken;
                    localStorage.setItem('xploitx_reg_draft', JSON.stringify(draftRecord));
                }
            } catch (e) {
                // Silently store locally if network is offline
            }
        }
    }

    // ==========================================
    // UTILITY HELPERS
    // ==========================================

    function validateEmailFormat(email) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    }

    function setFieldError(fieldId, errorMsg) {
        const input = document.getElementById(fieldId);
        const errSpan = document.getElementById(`err-${fieldId}`);
        if (input) {
            input.classList.add('error');
            input.setAttribute('aria-invalid', 'true');
            if (errSpan) input.setAttribute('aria-describedby', `err-${fieldId}`);
        }
        if (errSpan) {
            errSpan.textContent = errorMsg;
            errSpan.classList.add('visible');
        }
    }

    function clearFieldError(fieldId) {
        const input = document.getElementById(fieldId);
        const errSpan = document.getElementById(`err-${fieldId}`);
        if (input) {
            input.classList.remove('error');
            input.setAttribute('aria-invalid', 'false');
        }
        if (errSpan) {
            errSpan.classList.remove('visible');
        }
    }

    function showAlertBanner(type, message) {
        const banner = document.getElementById('reg-alert-banner');
        const textEl = document.getElementById('reg-alert-text');
        const iconEl = document.getElementById('reg-alert-icon');
        if (!banner || !textEl) return;

        banner.className = `reg-alert-banner ${type}`;
        textEl.textContent = message;
        if (iconEl) {
            iconEl.className = type === 'error' ? 'fas fa-circle-exclamation text-lg' : 'fas fa-circle-check text-lg';
        }
        banner.style.display = 'flex';
        banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function hideAlertBanner() {
        const banner = document.getElementById('reg-alert-banner');
        if (banner) banner.style.display = 'none';
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function debounce(fn, delay) {
        let timer = null;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), delay);
        };
    }

})();
