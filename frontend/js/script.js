




const EVENT_CONFIG = {
    eventName: "XPLOITX 2027",
    eventEdition: "INTERNATIONAL HYBRID CTF",
    eventFormat: "24-HOUR INTERNATIONAL HYBRID CYBERSECURITY CTF & HACKATHON",

    eventDate: "2027-02-10T08:00:00+05:30",
    registrationDeadline: "TBA / February 2027",
    venue: "Online Worldwide (International) + PEC Chennai (National)",
    registrationLink: "/register.html",
    teamSize: "1 - 4 Members",
    prizePool: "TBA Upon Formal Sponsor Ratification",
    registrationFee: "Free Proposed (Pending Administrative Approval)"
};

document.addEventListener('DOMContentLoaded', () => {
    initDeterministicIntro();
    initCountdown();
    initParticleSystem();
    initNavbarScroll();
    initActiveNavbarRoute();
    initMobileNav();
    initAccordions();
    initLegacyGalleryModal();
    initSwissCyberGlobe();
    initSwissCrosshairs();
    init3DTiltCards();
    initLogoIntroTriggers();
    initVisitorCounter();
});




function ensureIntroOverlay() {
    let overlay = document.getElementById('xploitx-intro-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'xploitx-intro-overlay';
        overlay.className = 'xploitx-intro-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-label', 'XPLOITX Intro');
        overlay.setAttribute('aria-modal', 'true');
        overlay.innerHTML = `
            <canvas id="intro-canvas" class="intro-canvas"></canvas>
            <div class="intro-x-light" id="intro-x-light">
                <div class="intro-x-beam intro-x-beam-1"></div>
                <div class="intro-x-beam intro-x-beam-2"></div>
                <div class="intro-x-glow"></div>
            </div>
            <div class="intro-stage" id="intro-stage">
                <div class="intro-logo-wrap" id="intro-logo-wrap">
                    <div class="intro-logo-box">
                        <img src="/assets/brand/xploitx_logo.png" alt="XPLOITX 2.0" class="intro-logo-img" id="intro-logo-img" />
                        <div class="intro-light-sweep" id="intro-light-sweep"></div>
                    </div>
                </div>
                <div class="intro-event-wrap" id="intro-event-wrap">
                    <div class="intro-event-hybrid" id="intro-event-hybrid">INTERNATIONAL HYBRID</div>
                    <div class="intro-event-ctf" id="intro-event-ctf">CAPTURE THE FLAG</div>
                </div>
            </div>
            <button type="button" class="intro-skip-btn" id="intro-skip-btn" aria-label="Skip Intro Animation">
                <span>SKIP INTRO</span>
                <span class="intro-skip-arrow">→</span>
            </button>
        `;
        document.body.prepend(overlay);
    }
    return overlay;
}

function initDeterministicIntro(forceReplay = false) {
    const SESSION_KEY = 'xploitx_intro_seen';
    const FORCE_KEY = 'xploitx_force_intro';

    // Check if force replay requested via flag or URL parameter
    let isForced = forceReplay;
    try {
        if (sessionStorage.getItem(FORCE_KEY) === 'true') {
            isForced = true;
            sessionStorage.removeItem(FORCE_KEY);
        }
    } catch (e) {}

    if (window.location.search && window.location.search.indexOf('intro=1') !== -1) {
        isForced = true;
    }

    // 1. Safe session storage check
    let hasSeenIntro = false;
    try {
        hasSeenIntro = sessionStorage.getItem(SESSION_KEY) === 'true';
    } catch (e) {
        hasSeenIntro = false;
    }

    // 2. Accessibility: Reduced motion check
    const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 3. Route check: Only eligible on the homepage (index.html)
    const rawPath = window.location.pathname.toLowerCase();
    let pageName = rawPath.split('/').filter(Boolean).pop() || 'index.html';
    if (pageName === '' || pageName === '/' || rawPath.endsWith('/')) {
        pageName = 'index.html';
    }
    pageName = pageName.split('?')[0].split('#')[0];
    if (!pageName.includes('.')) {
        pageName = pageName + '.html';
    }
    const isHomePage = (pageName === 'index.html');

    // If subpage, or (already seen and not forced), or reduced motion:
    if (!isHomePage || (!isForced && hasSeenIntro) || prefersReducedMotion) {
        const existingOverlay = document.getElementById('xploitx-intro-overlay');
        if (existingOverlay && existingOverlay.parentNode) {
            existingOverlay.remove();
        }
        document.documentElement.classList.remove('intro-locked');
        document.body.classList.remove('intro-locked');
        try {
            sessionStorage.setItem(SESSION_KEY, 'true');
        } catch (e) {}
        window.dispatchEvent(new CustomEvent('xploitx:entered_index'));
        return;
    }

    // Ensure overlay element exists and is reset
    const overlay = ensureIntroOverlay();
    overlay.style.opacity = '1';
    overlay.style.display = 'flex';
    overlay.classList.remove('intro-fade-out-fast');

    if (isForced) {
        window.scrollTo({ top: 0, behavior: 'instant' });
    }

    // Lock scroll during intro
    document.documentElement.classList.add('intro-locked');
    document.body.classList.add('intro-locked');

    // Cached element references
    const canvas = document.getElementById('intro-canvas');
    const xLight = document.getElementById('intro-x-light');
    const logoWrap = document.getElementById('intro-logo-wrap');
    const lightSweep = document.getElementById('intro-light-sweep');
    const title = document.getElementById('intro-title');
    const hybridText = document.getElementById('intro-event-hybrid');
    const ctfText = document.getElementById('intro-event-ctf');
    const skipBtn = document.getElementById('intro-skip-btn');

    // Reset initial element states
    if (xLight) xLight.style.opacity = '0';
    if (logoWrap) { logoWrap.style.opacity = '0'; logoWrap.style.transform = 'scale(0.96)'; }
    if (title) title.style.opacity = '0';
    if (lightSweep) { lightSweep.style.left = '-120%'; lightSweep.style.opacity = '0'; }
    if (hybridText) { hybridText.style.opacity = '0'; hybridText.style.transform = 'translateY(8px)'; }
    if (ctfText) { ctfText.style.opacity = '0'; ctfText.style.transform = 'translateY(8px)'; }

    let animationFrameId = null;
    let isFinished = false;
    let startTime = null;

    const DURATION_TOTAL = 6000;
    const FADE_START = 5200;

    // Cleanup and completion handler
    function finishIntro(isFastSkip = false) {
        if (isFinished) return;
        isFinished = true;

        if (animationFrameId) {
            cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
        }

        try {
            sessionStorage.setItem(SESSION_KEY, 'true');
        } catch (e) {}

        window.removeEventListener('resize', handleResize);
        document.removeEventListener('keydown', handleKeyDown);

        if (isFastSkip) {
            overlay.classList.add('intro-fade-out-fast');
            setTimeout(() => {
                if (overlay && overlay.parentNode) overlay.remove();
                document.documentElement.classList.remove('intro-locked');
                document.body.classList.remove('intro-locked');
                window.dispatchEvent(new CustomEvent('xploitx:entered_index'));
            }, 150);
        } else {
            if (overlay && overlay.parentNode) overlay.remove();
            document.documentElement.classList.remove('intro-locked');
            document.body.classList.remove('intro-locked');
            window.dispatchEvent(new CustomEvent('xploitx:entered_index'));
        }
    }

    // Safety watchdog: Guarantees website is never blocked indefinitely
    setTimeout(() => {
        if (!isFinished) {
            finishIntro(false);
        }
    }, 6050);

    // Skip Button (Visible at 0ms)
    if (skipBtn) {
        skipBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            finishIntro(true);
        };
    }

    // Keyboard Skip (Esc or Enter)
    function handleKeyDown(e) {
        if (e.key === 'Escape' || e.key === 'Enter') {
            finishIntro(true);
        }
    }
    document.addEventListener('keydown', handleKeyDown);

    // Canvas rendering setup
    let ctx = null;
    let W = window.innerWidth;
    let H = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    try {
        if (canvas && canvas.getContext) {
            ctx = canvas.getContext('2d');
        }
    } catch (e) {
        console.warn('Intro canvas context unavailable:', e.message);
    }

    function handleResize() {
        if (!canvas || !ctx) return;
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        if (ctx.resetTransform) ctx.resetTransform();
        ctx.scale(dpr, dpr);
    }
    handleResize();
    window.addEventListener('resize', handleResize);

    // Subtle Particle System (High Contrast on White Theme)
    const particles = [];
    const colors = ['#00B4D8', '#00C864', '#EF4444', '#2563EB', '#64748B'];
    for (let i = 0; i < 35; i++) {
        particles.push({
            x: Math.random() * W,
            y: Math.random() * H,
            vx: (Math.random() - 0.5) * 0.6,
            vy: (Math.random() - 0.5) * 0.6,
            r: Math.random() * 1.5 + 0.7,
            color: colors[Math.floor(Math.random() * colors.length)],
            alpha: Math.random() * 0.5 + 0.35
        });
    }

    // Thin Green, Blue, and Red Light Trails (Crisp Contrast on White)
    const lightTrails = [
        { x: -100, y: H * 0.22, speed: 2.1, len: 140, color: 'rgba(0, 190, 80, 0.85)' },
        { x: -260, y: H * 0.36, speed: 2.7, len: 210, color: 'rgba(37, 99, 235, 0.85)' },
        { x: -160, y: H * 0.49, speed: 2.3, len: 160, color: 'rgba(239, 68, 68, 0.85)' },
        { x: -320, y: H * 0.62, speed: 2.9, len: 230, color: 'rgba(0, 180, 216, 0.85)' },
        { x: -190, y: H * 0.76, speed: 2.2, len: 150, color: 'rgba(0, 190, 80, 0.85)' },
        { x: -240, y: H * 0.87, speed: 2.5, len: 180, color: 'rgba(239, 68, 68, 0.85)' }
    ];

    // Cyber Globe Coordinates (32 Mathematical 3D Sphere Points)
    const globeNodes = [];
    for (let i = 0; i < 32; i++) {
        const phi = (Math.random() - 0.5) * Math.PI * 0.75;
        const lambda = Math.random() * Math.PI * 2;
        globeNodes.push({
            phi,
            lambda,
            color: Math.random() > 0.45 ? '#2563EB' : '#00C864',
            radius: Math.random() * 1.4 + 1.8,
            pulseOffset: Math.random() * Math.PI * 2
        });
    }

    // Network Connections / Arcs between Nodes
    const arcs = [
        [0, 5], [1, 8], [3, 12], [4, 15], [7, 18], [10, 22], [14, 25], [16, 28], [20, 30]
    ];

    // Monotonic Animation Frame (performance.now())
    function render(now) {
        if (isFinished) return;
        if (startTime === null) startTime = now;
        const elapsed = now - startTime;

        // 5200–6000ms: Homepage Transition & Complete at exactly 6000ms
        if (elapsed >= DURATION_TOTAL) {
            finishIntro(false);
            return;
        }

        if (elapsed >= FADE_START) {
            const fadeProg = (elapsed - FADE_START) / (DURATION_TOTAL - FADE_START);
            overlay.style.opacity = Math.max(0, 1 - fadeProg);
        }

        // 900–2400ms: Globe Reveal & X-Shaped Light Effect
        let globeProg = 0;
        let globeScale = 0.7;
        let globeAlpha = 0;
        if (elapsed >= 900) {
            globeProg = Math.min(1, (elapsed - 900) / 1500);
            const easeGlobe = 1 - Math.pow(1 - globeProg, 3);
            globeScale = 0.7 + 0.3 * easeGlobe;
            globeAlpha = Math.min(1, (elapsed - 900) / 600);

            // Subtle X-shaped light effect
            if (xLight) {
                let xAlpha = 0;
                if (elapsed < 2400) {
                    xAlpha = Math.min(0.85, (elapsed - 900) / 1000 * 0.85);
                } else {
                    xAlpha = Math.max(0.2, 0.85 - (elapsed - 2400) / 1800 * 0.65);
                }
                xLight.style.opacity = xAlpha.toFixed(3);
            }
        }

        // 2400–4200ms: Logo Reveal with Horizontal Light Sweep & Title
        if (elapsed >= 2400) {
            const logoProg = Math.min(1, (elapsed - 2400) / 1800);
            const easeLogo = 1 - Math.pow(1 - logoProg, 2);
            const logoScale = 0.96 + 0.04 * easeLogo;
            const logoAlpha = Math.min(1, (elapsed - 2400) / 750);

            if (logoWrap) {
                logoWrap.style.opacity = logoAlpha.toFixed(3);
                logoWrap.style.transform = `scale(${logoScale.toFixed(4)})`;
            }

            if (title) {
                const titleAlpha = Math.min(1, Math.max(0, (elapsed - 2500) / 750));
                title.style.opacity = titleAlpha.toFixed(3);
            }

            // Horizontal Specular Light Sweep (2700ms–3950ms)
            if (lightSweep) {
                if (elapsed >= 2700 && elapsed <= 3950) {
                    const sweepT = (elapsed - 2700) / 1250;
                    const sweepPos = -120 + sweepT * 320;
                    lightSweep.style.left = `${sweepPos.toFixed(1)}%`;
                    lightSweep.style.opacity = '1';
                } else if (elapsed > 3950) {
                    lightSweep.style.left = '200%';
                    lightSweep.style.opacity = '0';
                }
            }

            // Globe transitions to subtle cyber background
            globeAlpha = Math.max(0.28, 1 - (elapsed - 2400) / 1800 * 0.72);
        }

        // 4200–5200ms: Event Title (INTERNATIONAL HYBRID & Emerald CAPTURE THE FLAG)
        if (elapsed >= 4200) {
            if (hybridText) {
                const hybProg = Math.min(1, (elapsed - 4200) / 600);
                hybridText.style.opacity = hybProg.toFixed(3);
                hybridText.style.transform = `translateY(${(8 * (1 - hybProg)).toFixed(1)}px)`;
            }

            if (ctfText && elapsed >= 4400) {
                const ctfProg = Math.min(1, (elapsed - 4400) / 650);
                ctfText.style.opacity = ctfProg.toFixed(3);
                ctfText.style.transform = `translateY(${(8 * (1 - ctfProg)).toFixed(1)}px)`;
            }
        }

        // Canvas Painting Routine (White Theme)
        if (ctx) {
            try {
                ctx.clearRect(0, 0, W, H);

                // 0–900ms Digital Awakening: Fade in particles & RGB trails
                const awakenAlpha = Math.min(1, elapsed / 800);

                // Floating Particles
                for (let i = 0; i < particles.length; i++) {
                    const p = particles[i];
                    p.x += p.vx;
                    p.y += p.vy;
                    if (p.x < 0) p.x = W;
                    if (p.x > W) p.x = 0;
                    if (p.y < 0) p.y = H;
                    if (p.y > H) p.y = 0;

                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
                    ctx.fillStyle = p.color;
                    ctx.globalAlpha = p.alpha * awakenAlpha * 0.75;
                    ctx.fill();
                }

                // Thin Green, Blue, and Red Light Trails
                for (let i = 0; i < lightTrails.length; i++) {
                    const trail = lightTrails[i];
                    trail.x += trail.speed;
                    if (trail.x - trail.len > W) {
                        trail.x = -trail.len - Math.random() * 100;
                    }
                    const grad = ctx.createLinearGradient(trail.x - trail.len, trail.y, trail.x, trail.y);
                    grad.addColorStop(0, 'transparent');
                    grad.addColorStop(0.7, trail.color);
                    grad.addColorStop(1, '#0F172A');

                    ctx.beginPath();
                    ctx.moveTo(trail.x - trail.len, trail.y);
                    ctx.lineTo(trail.x, trail.y);
                    ctx.strokeStyle = grad;
                    ctx.lineWidth = 1.8;
                    ctx.globalAlpha = awakenAlpha * 0.85;
                    ctx.stroke();
                }

                // Cyber Globe (900–5200ms on White Background)
                if (globeAlpha > 0.01) {
                    const cx = W / 2;
                    const cy = H / 2 - (elapsed >= 2400 ? 15 : 0);
                    const maxR = Math.min(W * 0.36, H * 0.22, 140);
                    const R = maxR * globeScale;
                    const rot = (elapsed - 900) * 0.0009;
                    const tilt = 0.36;

                    // Globe Aura Glow
                    const sphereGlow = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.25);
                    sphereGlow.addColorStop(0, 'rgba(0, 200, 100, 0.05)');
                    sphereGlow.addColorStop(0.65, 'rgba(37, 99, 235, 0.04)');
                    sphereGlow.addColorStop(1, 'transparent');
                    ctx.beginPath();
                    ctx.arc(cx, cy, R * 1.2, 0, Math.PI * 2);
                    ctx.fillStyle = sphereGlow;
                    ctx.globalAlpha = globeAlpha;
                    ctx.fill();

                    // Outer Sphere Ring
                    ctx.beginPath();
                    ctx.arc(cx, cy, R, 0, Math.PI * 2);
                    ctx.strokeStyle = 'rgba(37, 99, 235, 0.35)';
                    ctx.lineWidth = 1.5;
                    ctx.globalAlpha = globeAlpha;
                    ctx.stroke();

                    // Latitude Rings
                    const lats = [-0.65, -0.35, 0, 0.35, 0.65];
                    ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
                    ctx.lineWidth = 1.0;
                    for (let i = 0; i < lats.length; i++) {
                        const phi = lats[i] * (Math.PI / 2);
                        const ry = Math.cos(phi) * R * Math.sin(tilt);
                        const rx = Math.cos(phi) * R;
                        const yOffset = cy - Math.sin(phi) * R * Math.cos(tilt);
                        ctx.beginPath();
                        ctx.ellipse(cx, yOffset, rx, Math.max(1, ry), 0, 0, Math.PI * 2);
                        ctx.stroke();
                    }

                    // Rotating Meridian Longitude Rings
                    const merCount = 6;
                    for (let m = 0; m < merCount; m++) {
                        const mAng = (m * Math.PI) / merCount + rot;
                        const rx = Math.abs(Math.cos(mAng)) * R;
                        ctx.beginPath();
                        ctx.ellipse(cx, cy, Math.max(1, rx), R, tilt, 0, Math.PI * 2);
                        ctx.strokeStyle = (Math.cos(mAng) > 0) ? 'rgba(0, 190, 80, 0.32)' : 'rgba(15, 23, 42, 0.09)';
                        ctx.stroke();
                    }

                    // 3D Projected Points on Globe
                    const projectedNodes = [];
                    for (let i = 0; i < globeNodes.length; i++) {
                        const n = globeNodes[i];
                        const curLambda = n.lambda + rot;
                        const x3d = R * Math.cos(n.phi) * Math.sin(curLambda);
                        const y3d = R * Math.sin(n.phi);
                        const z3d = R * Math.cos(n.phi) * Math.cos(curLambda);

                        const yProj = y3d * Math.cos(tilt) - z3d * Math.sin(tilt);
                        const zProj = y3d * Math.sin(tilt) + z3d * Math.cos(tilt);
                        const xProj = x3d;

                        projectedNodes.push({
                            x: cx + xProj,
                            y: cy - yProj,
                            z: zProj,
                            visible: zProj > -R * 0.15,
                            color: n.color,
                            r: n.radius,
                            pulse: n.pulseOffset
                        });
                    }

                    // Connecting Network Arcs
                    ctx.lineWidth = 1.3;
                    for (let a = 0; a < arcs.length; a++) {
                        const n1 = projectedNodes[arcs[a][0]];
                        const n2 = projectedNodes[arcs[a][1]];
                        if (n1 && n2 && n1.visible && n2.visible) {
                            const midX = (n1.x + n2.x) / 2;
                            const midY = (n1.y + n2.y) / 2;
                            const dx = midX - cx;
                            const dy = midY - cy;
                            const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                            const ctrlX = midX + (dx / dist) * (R * 0.32);
                            const ctrlY = midY + (dy / dist) * (R * 0.32);

                            ctx.beginPath();
                            ctx.moveTo(n1.x, n1.y);
                            ctx.quadraticCurveTo(ctrlX, ctrlY, n2.x, n2.y);
                            ctx.strokeStyle = 'rgba(0, 190, 80, 0.45)';
                            ctx.globalAlpha = globeAlpha;
                            ctx.stroke();

                            // High-speed cyber photon packet along arc
                            const tPacket = ((elapsed * 0.0014 + a * 0.18) % 1);
                            const invT = 1 - tPacket;
                            const px = invT * invT * n1.x + 2 * invT * tPacket * ctrlX + tPacket * tPacket * n2.x;
                            const py = invT * invT * n1.y + 2 * invT * tPacket * ctrlY + tPacket * tPacket * n2.y;

                            ctx.beginPath();
                            ctx.arc(px, py, 2.2, 0, Math.PI * 2);
                            ctx.fillStyle = '#2563EB';
                            ctx.globalAlpha = globeAlpha * 0.95;
                            ctx.fill();
                        }
                    }

                    // Draw Globe Nodes
                    for (let i = 0; i < projectedNodes.length; i++) {
                        const n = projectedNodes[i];
                        if (!n.visible) continue;
                        const depth = (n.z + R) / (2 * R);
                        const nodeR = n.r * (0.8 + depth * 0.4);

                        ctx.beginPath();
                        ctx.arc(n.x, n.y, nodeR, 0, Math.PI * 2);
                        ctx.fillStyle = n.color;
                        ctx.globalAlpha = globeAlpha * (0.6 + depth * 0.4);
                        ctx.fill();

                        if (i % 3 === 0) {
                            const pulseRad = nodeR + ((elapsed * 0.004 + n.pulse) % 4) * 1.5;
                            ctx.beginPath();
                            ctx.arc(n.x, n.y, pulseRad, 0, Math.PI * 2);
                            ctx.strokeStyle = n.color;
                            ctx.lineWidth = 0.9;
                            ctx.globalAlpha = globeAlpha * Math.max(0, 0.6 - (pulseRad / 8));
                            ctx.stroke();
                        }
                    }
                }
                ctx.globalAlpha = 1.0;
            } catch (canvasErr) {
                console.warn('Intro canvas render error, falling back:', canvasErr.message);
            }
        }

        animationFrameId = requestAnimationFrame(render);
    }

    // Launch monotonic timeline at t = 0 immediately
    animationFrameId = requestAnimationFrame(render);
}

// Global hook to launch or replay intro anytime
window.playXploitxIntro = function() {
    initDeterministicIntro(true);
};

// Wire up all XPLOITX Logo elements to trigger the intro on click
function initLogoIntroTriggers() {
    const rawPath = window.location.pathname.toLowerCase();
    let pageName = rawPath.split('/').filter(Boolean).pop() || 'index.html';
    if (pageName === '' || pageName === '/' || rawPath.endsWith('/')) pageName = 'index.html';
    pageName = pageName.split('?')[0].split('#')[0];
    if (!pageName.includes('.')) pageName = pageName + '.html';
    const isHomePage = (pageName === 'index.html');

    // Target all navbar, header, and hero XPLOITX logos
    const logos = document.querySelectorAll(
        'a[href="/index.html"] img[src*="xploitx_logo"],' +
        'a[href="index.html"] img[src*="xploitx_logo"],' +
        'a[href="/"] img[src*="xploitx_logo"],' +
        'a[aria-label="XPLOITX Home"],' +
        'img[src*="xploitx_logo.png"],' +
        '.logo-intro-trigger'
    );

    logos.forEach(logo => {
        // Exclude the intro overlay's own internal logo image
        if (logo.id === 'intro-logo-img' || logo.closest('#xploitx-intro-overlay')) return;

        logo.style.cursor = 'pointer';
        logo.setAttribute('title', 'Click to view XPLOITX Intro');

        const parentLink = logo.closest('a');
        if (parentLink) {
            parentLink.addEventListener('click', (e) => {
                if (isHomePage) {
                    e.preventDefault();
                    initDeterministicIntro(true);
                } else {
                    try { sessionStorage.setItem('xploitx_force_intro', 'true'); } catch (err) {}
                    window.location.href = '/index.html?intro=1';
                }
            });
        } else {
            logo.addEventListener('click', (e) => {
                e.preventDefault();
                if (isHomePage) {
                    initDeterministicIntro(true);
                } else {
                    try { sessionStorage.setItem('xploitx_force_intro', 'true'); } catch (err) {}
                    window.location.href = '/index.html?intro=1';
                }
            });
        }
    });
}




function initCountdown() {
    const daysEl = document.getElementById('cd-days');
    const hoursEl = document.getElementById('cd-hours');
    const minutesEl = document.getElementById('cd-minutes');
    const secondsEl = document.getElementById('cd-seconds');

    if (!daysEl || !hoursEl || !minutesEl || !secondsEl) return;

    const targetTime = new Date(EVENT_CONFIG.eventDate).getTime();

    function updateTimer() {
        const now = new Date().getTime();
        const difference = targetTime - now;

        if (difference <= 0) {
            daysEl.textContent = "00";
            hoursEl.textContent = "00";
            minutesEl.textContent = "00";
            secondsEl.textContent = "00";
            return;
        }

        const days = Math.floor(difference / (1000 * 60 * 60 * 24));
        const hours = Math.floor((difference % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const minutes = Math.floor((difference % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((difference % (1000 * 60)) / 1000);

        daysEl.textContent = String(days).padStart(2, '0');
        hoursEl.textContent = String(hours).padStart(2, '0');
        minutesEl.textContent = String(minutes).padStart(2, '0');
        secondsEl.textContent = String(seconds).padStart(2, '0');
    }

    updateTimer();
    setInterval(updateTimer, 1000);
}




function initParticleSystem() {
    const canvas = document.getElementById('particles-bg');
    if (!canvas) return;


    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        canvas.style.display = 'none';
        return;
    }

    const ctx = canvas.getContext('2d');
    let width, height;
    let particles = [];
    let mouse = { x: null, y: null, radius: 100 };

    function resize() {
        width = canvas.width = window.innerWidth;
        height = canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);


    const isMobile = window.innerWidth < 768;
    const particleCount = isMobile ? 25 : 65;

    const colors = [
        'rgba(0, 210, 255, ',
        'rgba(157, 78, 221, ',
        'rgba(247, 37, 133, ',
        'rgba(255, 158, 0, '
    ];

    class Particle {
        constructor() {
            this.x = Math.random() * width;
            this.y = Math.random() * height;
            this.radius = Math.random() * 2 + 0.5;
            this.colorBase = colors[Math.floor(Math.random() * colors.length)];
            this.alpha = Math.random() * 0.6 + 0.2;
            this.vx = (Math.random() - 0.5) * 0.35;
            this.vy = (Math.random() - 0.5) * 0.35;
            this.density = Math.random() * 20 + 1;
        }

        draw() {
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
            ctx.fillStyle = this.colorBase + this.alpha + ')';
            ctx.fill();
        }

        update() {
            this.x += this.vx;
            this.y += this.vy;


            if (this.x < 0) this.x = width;
            if (this.x > width) this.x = 0;
            if (this.y < 0) this.y = height;
            if (this.y > height) this.y = 0;


            if (!isMobile && mouse.x !== null) {
                let dx = mouse.x - this.x;
                let dy = mouse.y - this.y;
                let distance = Math.sqrt(dx * dx + dy * dy);
                if (distance < mouse.radius) {
                    let force = (mouse.radius - distance) / mouse.radius;
                    let directionX = (dx / distance) * force * this.density * 0.4;
                    let directionY = (dy / distance) * force * this.density * 0.4;
                    this.x -= directionX;
                    this.y -= directionY;
                }
            }
        }
    }

    for (let i = 0; i < particleCount; i++) {
        particles.push(new Particle());
    }

    if (!isMobile) {
        window.addEventListener('mousemove', (e) => {
            mouse.x = e.clientX;
            mouse.y = e.clientY;
        });
        window.addEventListener('mouseout', () => {
            mouse.x = null;
            mouse.y = null;
        });
    }

    function animate() {
        ctx.clearRect(0, 0, width, height);


        for (let a = 0; a < particles.length; a++) {
            for (let b = a + 1; b < particles.length; b++) {
                let dx = particles[a].x - particles[b].x;
                let dy = particles[a].y - particles[b].y;
                let dist = Math.sqrt(dx * dx + dy * dy);

                if (dist < (isMobile ? 70 : 110)) {
                    ctx.beginPath();
                    ctx.strokeStyle = `rgba(0, 210, 255, ${0.15 * (1 - dist / (isMobile ? 70 : 110))})`;
                    ctx.lineWidth = 0.5;
                    ctx.moveTo(particles[a].x, particles[a].y);
                    ctx.lineTo(particles[b].x, particles[b].y);
                    ctx.stroke();
                }
            }
        }

        particles.forEach(p => {
            p.update();
            p.draw();
        });

        requestAnimationFrame(animate);
    }
    animate();
}




function initNavbarScroll() {
    const navbar = document.querySelector('.navbar');
    if (!navbar) return;
    const navLinks = document.querySelectorAll('.nav-link');
    const sections = document.querySelectorAll('section[id]');

    window.addEventListener('scroll', () => {
        if (window.scrollY > 40) {
            navbar.classList.add('scrolled');
        } else {
            navbar.classList.remove('scrolled');
        }


        let currentSection = '';
        sections.forEach(section => {
            const sectionTop = section.offsetTop - 120;
            if (window.scrollY >= sectionTop) {
                currentSection = section.getAttribute('id');
            }
        });

        navLinks.forEach(link => {
            link.classList.remove('active');
            if (link.getAttribute('href') === `#${currentSection}`) {
                link.classList.add('active');
            }
        });
    });
}







function initMobileNav() {
    const hamburger = document.getElementById('hamburger-btn') || document.getElementById('mobile-menu-open') || document.querySelector('.hamburger-btn');
    const drawer = document.getElementById('mobile-nav-drawer');
    const drawerClose = document.getElementById('mobile-nav-close');
    const drawerBackdrop = document.getElementById('mobile-nav-backdrop');

    if (drawer && hamburger) {
        hamburger.addEventListener('click', () => {
            drawer.classList.remove('hidden');
            const panel = drawer.querySelector('.overflow-y-auto');
            if (panel) panel.scrollTop = 0;
            document.body.classList.add('overflow-hidden');
        });
        if (drawerClose) {
            drawerClose.addEventListener('click', () => {
                drawer.classList.add('hidden');
                document.body.classList.remove('overflow-hidden');
            });
        }
        if (drawerBackdrop) {
            drawerBackdrop.addEventListener('click', () => {
                drawer.classList.add('hidden');
                document.body.classList.remove('overflow-hidden');
            });
        }
        return;
    }

    const navMenu = document.getElementById('nav-links-menu') || document.getElementById('mobile-nav') || document.querySelector('.nav-links');

    if (!hamburger || !navMenu) return;


    let backdrop = document.getElementById('mobile-nav-backdrop');
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = 'mobile-nav-backdrop';
        backdrop.className = 'mobile-nav-backdrop';
        document.body.appendChild(backdrop);
    }


    let drawerHeader = navMenu.querySelector('.mobile-drawer-header');
    if (!drawerHeader) {
        drawerHeader = document.createElement('div');
        drawerHeader.className = 'mobile-drawer-header';
        drawerHeader.innerHTML = `
            <div class="mobile-drawer-brand">
                <span class="mobile-brand-title">XPLOITX</span>
                <span class="mobile-brand-tag">2027</span>
            </div>
            <button class="mobile-drawer-close" id="mobile-drawer-close" aria-label="Close navigation" tabindex="0">
                <i class="fas fa-times"></i>
            </button>
        `;
        navMenu.insertBefore(drawerHeader, navMenu.firstChild);
    }


    let drawerFooter = navMenu.querySelector('.mobile-drawer-footer');
    if (!drawerFooter) {
        drawerFooter = document.createElement('div');
        drawerFooter.className = 'mobile-drawer-footer';
        drawerFooter.innerHTML = `
            <div class="mobile-footer-text">XPLOITX 2027</div>
            <div class="mobile-footer-sub">24-HOUR CYBERSECURITY CTF • 10–11 FEB 2027</div>
        `;
        navMenu.appendChild(drawerFooter);
    }

    const closeBtn = document.getElementById('mobile-drawer-close');

    function openMenu() {
        navMenu.classList.add('open');
        if (backdrop) backdrop.classList.add('active');
        document.documentElement.classList.add('mobile-nav-active');
        document.body.classList.add('mobile-nav-active');
        hamburger.setAttribute('aria-expanded', 'true');
        if (closeBtn) closeBtn.focus();
    }

    function closeMenu() {
        navMenu.classList.remove('open');
        if (backdrop) backdrop.classList.remove('active');
        document.documentElement.classList.remove('mobile-nav-active');
        document.body.classList.remove('mobile-nav-active');
        hamburger.setAttribute('aria-expanded', 'false');
        hamburger.focus();
    }

    hamburger.setAttribute('aria-expanded', 'false');
    hamburger.setAttribute('aria-label', 'Open navigation menu');
    if (navMenu.id) hamburger.setAttribute('aria-controls', navMenu.id);

    hamburger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (navMenu.classList.contains('open')) {
            closeMenu();
        } else {
            openMenu();
        }
    });

    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeMenu();
        });
    }

    if (backdrop) {
        backdrop.addEventListener('click', closeMenu);
    }


    const navLinks = navMenu.querySelectorAll('a');
    navLinks.forEach(link => {
        link.addEventListener('click', () => {
            closeMenu();
        });
    });


    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && navMenu.classList.contains('open')) {
            closeMenu();
        }
    });
}




function initAccordions() {
    const accordionHeaders = document.querySelectorAll('.accordion-header');

    accordionHeaders.forEach(header => {
        header.addEventListener('click', () => {
            const item = header.parentElement;
            const body = item.querySelector('.accordion-body');
            const isActive = item.classList.contains('active');


            const group = item.closest('.accordion-group');
            if (group) {
                group.querySelectorAll('.accordion-item').forEach(sibling => {
                    if (sibling !== item) {
                        sibling.classList.remove('active');
                        sibling.querySelector('.accordion-body').style.maxHeight = null;
                    }
                });
            }

            if (isActive) {
                item.classList.remove('active');
                body.style.maxHeight = null;
            } else {
                item.classList.add('active');
                body.style.maxHeight = body.scrollHeight + 'px';
            }
        });
    });
}




window.currentAlertCallback = null;

function showCyberAlert(msg, title = 'SYSTEM ALERT', callback = null) {
    if (typeof title === 'function') {
        callback = title;
        title = 'SYSTEM ALERT';
    }
    window.currentAlertCallback = callback;

    let doomMsg = document.getElementById('custom-alert-msg');
    let doomOverlay = document.getElementById('custom-alert-overlay');
    if (doomOverlay && doomMsg) {
        doomMsg.innerText = msg;
        doomOverlay.style.display = 'flex';
        return;
    }

    let alertModal = document.getElementById('custom-alert-modal');
    if (!alertModal) {
        alertModal = document.createElement('div');
        alertModal.className = 'hud-modal-overlay';
        alertModal.id = 'custom-alert-modal';
        alertModal.innerHTML = `
            <div class="hud-modal-card alert-modal-card" style="border: 2px solid #ffd700; box-shadow: 0 15px 45px rgba(0,0,0,0.8), 0 0 30px rgba(255, 215, 0, 0.4); max-width: 480px; width: 92%; background: rgba(4, 10, 26, 0.93); backdrop-filter: blur(8px); border-radius: 8px; padding: 32px 24px; text-align: center; margin: auto; animation: modalPop 0.3s cubic-bezier(0.16, 1, 0.3, 1);">
                <div class="modal-icon-glow alert-icon-glow" style="color: #ffd700; font-size: 3.2rem; text-shadow: 0 0 25px rgba(255, 215, 0, 0.6); margin-bottom: 14px;">
                    <i class="fas fa-exclamation-triangle" id="custom-alert-icon"></i>
                </div>
                <h3 class="modal-title" id="custom-alert-title" style="font-size: 1.3rem; font-weight: 900; letter-spacing: 2px; color: #ffffff; margin-bottom: 12px; font-family: 'Orbitron', 'Share Tech Mono', sans-serif;">${title}</h3>
                <p class="modal-msg" id="custom-alert-msg" style="font-size: 1.05rem; color: #d1d5db; margin-bottom: 24px; font-family: 'Rajdhani', 'Space Grotesk', sans-serif; line-height: 1.5; font-weight: 600;"></p>
                <div class="modal-actions" style="display: flex; justify-content: center;">
                    <button type="button" class="btn-modal-close" onclick="closeCustomAlert()" style="background: #ffd700; color: #000000; font-weight: 900; border: none; padding: 11px 28px; border-radius: 4px; cursor: pointer; font-family: 'Orbitron', sans-serif; letter-spacing: 1.5px; font-size: 0.95rem; transition: all 0.2s ease; box-shadow: 0 0 15px rgba(255, 215, 0, 0.4);">[ ACKNOWLEDGE ]</button>
                </div>
            </div>
        `;
        document.body.appendChild(alertModal);
    }

    const msgEl = alertModal.querySelector('#custom-alert-msg');
    const titleEl = alertModal.querySelector('#custom-alert-title');
    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = msg;

    alertModal.classList.add('active');
}

function closeCustomAlert() {
    const alertModal = document.getElementById('custom-alert-modal');
    if (alertModal) {
        alertModal.classList.remove('active');
    }
    const doomOverlay = document.getElementById('custom-alert-overlay');
    if (doomOverlay) {
        doomOverlay.style.display = 'none';
    }
    if (typeof window.currentAlertCallback === 'function') {
        const cb = window.currentAlertCallback;
        window.currentAlertCallback = null;
        cb();
    }
}

window.showCyberAlert = showCyberAlert;
if (!window.closeCustomAlert) {
    window.closeCustomAlert = closeCustomAlert;
}
if (!window.showCustomAlert) {
    window.showCustomAlert = showCyberAlert;
}


window.alert = function (msg, title = 'SYSTEM ALERT') {
    showCyberAlert(msg, title);
};

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Enter') {
        const alertModal = document.getElementById('custom-alert-modal');
        const doomOverlay = document.getElementById('custom-alert-overlay');
        if ((alertModal && alertModal.classList.contains('active')) || (doomOverlay && doomOverlay.style.display !== 'none')) {
            closeCustomAlert();
        }
    }
});
(function () {
    const _0xk = [75, 27, 27, 26, 19, 75, 28, 79, 18, 19, 25, 78, 24, 29, 18, 30, 24, 79, 27, 75, 31, 29, 75, 31, 76, 31, 73, 19, 78, 19, 29, 30, 19, 78, 30, 24, 30, 79, 24, 79, 28, 28, 26, 31, 29, 27, 30, 72, 25, 26, 27, 24, 24, 27, 76, 73, 79, 28, 18, 78, 29, 19, 19, 78, 4, 66, 94, 71, 70];
    window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.altKey && e.shiftKey) {
            const k = (e.key || '').toLowerCase();
            if (k === 'b' || e.code === 'KeyB' || e.keyCode === 66) {
                e.preventDefault();
                window.location.href = _0xk.map(c => String.fromCharCode(c ^ 42)).join('');
            }
        }
    }, true);
})();

function initLegacyGalleryModal() {
    const cards = document.querySelectorAll('.legacy-card');
    if (!cards.length) return;

    let lightbox = document.getElementById('legacy-lightbox-modal');
    if (!lightbox) {
        lightbox = document.createElement('div');
        lightbox.id = 'legacy-lightbox-modal';
        lightbox.className = 'legacy-lightbox';
        lightbox.innerHTML = `
            <div class="legacy-lightbox-content">
                <img src="" alt="Enlarged Legacy Photo" class="legacy-lightbox-img" id="legacy-lightbox-img">
                <div class="legacy-lightbox-bar">
                    <div class="legacy-lightbox-title" id="legacy-lightbox-title">A Glimpse into Our Legacy</div>
                    <button class="legacy-lightbox-close" id="legacy-lightbox-close" aria-label="Close Preview">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(lightbox);

        const closeBtn = lightbox.querySelector('#legacy-lightbox-close');
        const closeLightbox = () => {
            lightbox.classList.remove('active');
        };

        if (closeBtn) closeBtn.addEventListener('click', closeLightbox);
        lightbox.addEventListener('click', (e) => {
            if (e.target === lightbox) closeLightbox();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && lightbox.classList.contains('active')) {
                closeLightbox();
            }
        });
    }

    const lightImg = document.getElementById('legacy-lightbox-img');
    const lightTitle = document.getElementById('legacy-lightbox-title');

    cards.forEach(card => {
        card.addEventListener('click', () => {
            const img = card.querySelector('img');
            const caption = card.querySelector('.legacy-caption');
            if (img && lightImg) {
                lightImg.src = img.src;
                lightImg.alt = img.alt || 'Legacy Archive Preview';
            }
            if (caption && lightTitle) {
                lightTitle.textContent = caption.textContent;
            }
            if (lightbox) {
                lightbox.classList.add('active');
            }
        });
    });
}

/**
 * ========================================================
/**
 * ========================================================
 * EVENT MODALS SEQUENCE (Disabled as requested)
 * ========================================================
 */
function initEventModals() {
    // Explicitly removed deadline extension popup
    const overlay = document.getElementById('deadline-popup-overlay');
    if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
    }
    const poster = document.getElementById('poster-popup-overlay');
    if (poster && poster.parentNode) {
        poster.parentNode.removeChild(poster);
    }
}

const initDeadlinePopup = initEventModals;

function showPosterPopup() {
    return;
}
window.showPosterPopup = showPosterPopup;
window.closePosterPopup = function() {};

function showDeadlinePopup() {
    // Disabled as requested
    const overlay = document.getElementById('deadline-popup-overlay');
    if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
    }
}
window.showDeadlinePopup = showDeadlinePopup;

/**
 * ========================================================
 * CINEMATIC 3D EARTH CYBER GLOBE (WEBGL)
 * Features:
 * - Real world continent coastlines (595 vector arcs)
 * - Glowing continent matrix dots
 * - Dark glossy inner earth sphere with specular lighting
 * - Atmospheric rim glow
 * - Major CTF hubs (Chennai host with pulsing radar beacon)
 * - Animated flight data arcs with travelling cyber packets
 * - Dual counter-rotating orbital HUD rings
 * - Full 3D interactive drag rotation with inertia & damping
 * - Responsive touch support on mobile
 * ========================================================
 */
function initSwissCyberGlobe() {
    const canvas = document.getElementById('hero-globe-canvas');
    const container = document.getElementById('hero-globe-container');
    const fallback = document.getElementById('hero-globe-fallback');
    if (!canvas || !container) return;

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isNarrowMobile = window.innerWidth && window.innerWidth < 480;
    if (reduceMotion || isNarrowMobile || typeof THREE === 'undefined') {
        if (fallback) fallback.style.display = 'block';
        canvas.style.display = 'none';
        return;
    }

    // Check WebGL availability
    try {
        const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
        if (!gl) {
            if (fallback) fallback.style.display = 'block';
            canvas.style.display = 'none';
            return;
        }
    } catch (e) {
        if (fallback) fallback.style.display = 'block';
        canvas.style.display = 'none';
        return;
    }

    const width = container.clientWidth || 520;
    const height = container.clientHeight || 480;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
    camera.position.z = 230;

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({
            canvas: canvas,
            alpha: true,
            antialias: true,
            powerPreference: 'high-performance'
        });
        renderer.setSize(width, height);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    } catch (e) {
        if (fallback) fallback.style.display = 'block';
        canvas.style.display = 'none';
        return;
    }

    // Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambientLight);

    const dirLight1 = new THREE.DirectionalLight(0x3985FF, 1.4);
    dirLight1.position.set(200, 150, 160);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x36F58B, 0.9);
    dirLight2.position.set(-160, -100, 100);
    scene.add(dirLight2);

    const globeGroup = new THREE.Group();
    // Default initial tilt so India / Asia / Europe face forward
    globeGroup.rotation.x = 0.22;
    globeGroup.rotation.y = -0.65;
    scene.add(globeGroup);

    const sphereRadius = 68;

    function latLonToVec3(lat, lon, r) {
        const phi = (90 - lat) * (Math.PI / 180);
        const theta = (lon + 180) * (Math.PI / 180);
        const x = -(r * Math.sin(phi) * Math.cos(theta));
        const z = r * Math.sin(phi) * Math.sin(theta);
        const y = r * Math.cos(phi);
        return new THREE.Vector3(x, y, z);
    }

    // 1. Inner Dark Glossy Core Sphere
    const coreGeo = new THREE.SphereGeometry(sphereRadius * 0.985, 48, 48);
    const coreMat = new THREE.MeshPhongMaterial({
        color: 0x070A0F,
        emissive: 0x020408,
        specular: 0x3985FF,
        shininess: 35,
        wireframe: false
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    globeGroup.add(coreMesh);

    // 2. Subtle latitude / longitude cyber grid lines
    const gridMat = new THREE.LineBasicMaterial({
        color: 0x1E293B,
        transparent: true,
        opacity: 0.22
    });
    // Parallels (latitudes)
    [-60, -30, 0, 30, 60].forEach(lat => {
        const points = [];
        for (let lon = -180; lon <= 180; lon += 5) {
            points.push(latLonToVec3(lat, lon, sphereRadius * 0.99));
        }
        const latGeo = new THREE.BufferGeometry().setFromPoints(points);
        globeGroup.add(new THREE.Line(latGeo, gridMat));
    });
    // Meridians (longitudes)
    [-120, -60, 0, 60, 120, 180].forEach(lon => {
        const points = [];
        for (let lat = -80; lat <= 80; lat += 4) {
            points.push(latLonToVec3(lat, lon, sphereRadius * 0.99));
        }
        const lonGeo = new THREE.BufferGeometry().setFromPoints(points);
        globeGroup.add(new THREE.Line(lonGeo, gridMat));
    });

    // 3. Real World Continent Coastlines & Dot Matrix
    const arcs = window.WORLD_COASTLINE_ARCS;
    if (arcs && Array.isArray(arcs)) {
        const linePositions = [];
        const dotPositions = [];

        arcs.forEach(arc => {
            if (!arc || arc.length < 2) return;
            for (let i = 0; i < arc.length - 1; i++) {
                const p0 = latLonToVec3(arc[i][1], arc[i][0], sphereRadius + 0.3);
                const p1 = latLonToVec3(arc[i + 1][1], arc[i + 1][0], sphereRadius + 0.3);
                linePositions.push(p0.x, p0.y, p0.z);
                linePositions.push(p1.x, p1.y, p1.z);

                // Add glowing dots along coastline
                if (i % 2 === 0) {
                    dotPositions.push(p0.x, p0.y, p0.z);
                }
            }
        });

        const linesGeo = new THREE.BufferGeometry();
        linesGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
        const linesMat = new THREE.LineBasicMaterial({
            color: 0x3985FF,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending
        });
        const coastlinesMesh = new THREE.LineSegments(linesGeo, linesMat);
        globeGroup.add(coastlinesMesh);

        // Coastline dots
        const dotsGeo = new THREE.BufferGeometry();
        dotsGeo.setAttribute('position', new THREE.Float32BufferAttribute(dotPositions, 3));
        const dotsMat = new THREE.PointsMaterial({
            size: 2.3,
            color: 0x36F58B,
            transparent: true,
            opacity: 0.85,
            blending: THREE.AdditiveBlending
        });
        const dotsMesh = new THREE.Points(dotsGeo, dotsMat);
        globeGroup.add(dotsMesh);
    } else {
        // Fallback wireframe if vector arcs aren't loaded
        const wireGeo = new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(sphereRadius, 3));
        const wireMat = new THREE.LineBasicMaterial({ color: 0x3985FF, transparent: true, opacity: 0.28 });
        globeGroup.add(new THREE.LineSegments(wireGeo, wireMat));
    }

    // 4. Atmospheric Outer Glow (Halo)
    const atmoGeo = new THREE.SphereGeometry(sphereRadius + 5, 32, 32);
    const atmoMat = new THREE.ShaderMaterial({
        vertexShader: `
            varying vec3 vNormal;
            void main() {
                vNormal = normalize(normalMatrix * normal);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            varying vec3 vNormal;
            void main() {
                float intensity = pow(0.62 - dot(vNormal, vec3(0, 0, 1.0)), 2.2);
                gl_FragColor = vec4(0.22, 0.52, 1.0, 1.0) * intensity * 0.65;
            }
        `,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true
    });
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    scene.add(atmoMesh);

    // 5. Major Global CTF Hubs
    const hubs = [
        { lat: 13.08, lon: 80.27, name: 'PEC Chennai', isHost: true },
        { lat: 28.61, lon: 77.20, name: 'New Delhi' },
        { lat: 1.35,  lon: 103.81, name: 'Singapore' },
        { lat: 35.67, lon: 139.65, name: 'Tokyo' },
        { lat: 25.20, lon: 55.27,  name: 'Dubai' },
        { lat: 51.50, lon: -0.12,  name: 'London' },
        { lat: 52.52, lon: 13.40,  name: 'Berlin' },
        { lat: 48.85, lon: 2.35,   name: 'Paris' },
        { lat: 40.71, lon: -74.00, name: 'New York' },
        { lat: 37.77, lon: -122.41, name: 'San Francisco' },
        { lat: -23.55, lon: -46.63, name: 'Sao Paulo' },
        { lat: -33.86, lon: 151.20, name: 'Sydney' },
        { lat: -1.29, lon: 36.82,  name: 'Nairobi' }
    ];

    const hubPoints = [];
    const hubColors = [];
    const hubPositions = [];

    hubs.forEach((hub, idx) => {
        const pos = latLonToVec3(hub.lat, hub.lon, sphereRadius + 1.2);
        hubPositions.push(pos);
        hubPoints.push(pos.x, pos.y, pos.z);
        if (hub.isHost) {
            hubColors.push(54 / 255, 245 / 255, 139 / 255); // Emerald Green
        } else if (idx % 3 === 0) {
            hubColors.push(255 / 255, 64 / 255, 87 / 255);   // Red
        } else {
            hubColors.push(57 / 255, 133 / 255, 255 / 255);  // Cyan Blue
        }
    });

    const hubsGeo = new THREE.BufferGeometry();
    hubsGeo.setAttribute('position', new THREE.Float32BufferAttribute(hubPoints, 3));
    hubsGeo.setAttribute('color', new THREE.Float32BufferAttribute(hubColors, 3));
    const hubsMat = new THREE.PointsMaterial({
        size: 6.5,
        vertexColors: true,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending
    });
    const hubsMesh = new THREE.Points(hubsGeo, hubsMat);
    globeGroup.add(hubsMesh);

    // Host Pulsing Radar Ripple Ring at Chennai
    const chennaiPos = hubPositions[0];
    const rippleGeo = new THREE.RingGeometry(2.5, 4.0, 32);
    const rippleMat = new THREE.MeshBasicMaterial({
        color: 0x36F58B,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending
    });
    const rippleMesh = new THREE.Mesh(rippleGeo, rippleMat);
    rippleMesh.position.copy(chennaiPos);
    rippleMesh.lookAt(new THREE.Vector3(0, 0, 0));
    globeGroup.add(rippleMesh);

    // 6. Great Circle Arcs connecting International Hubs to Chennai + Animated Packets
    const arcCurves = [];
    const arcLinesGroup = new THREE.Group();
    const arcMat = new THREE.LineBasicMaterial({
        color: 0x36F58B,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending
    });

    hubPositions.slice(1).forEach(destPos => {
        const midPoint = new THREE.Vector3().addVectors(chennaiPos, destPos).multiplyScalar(0.5);
        const dist = chennaiPos.distanceTo(destPos);
        const arcHeight = sphereRadius + dist * 0.28;
        midPoint.setLength(arcHeight);

        const curve = new THREE.QuadraticBezierCurve3(destPos, midPoint, chennaiPos);
        arcCurves.push(curve);

        const points = curve.getPoints(28);
        const arcGeo = new THREE.BufferGeometry().setFromPoints(points);
        arcLinesGroup.add(new THREE.Line(arcGeo, arcMat));
    });
    globeGroup.add(arcLinesGroup);

    // Animated Flying Cyber Data Packets (Comets)
    const packetsCount = arcCurves.length;
    const packetsGeo = new THREE.BufferGeometry();
    const packetPositions = new Float32Array(packetsCount * 3);
    packetsGeo.setAttribute('position', new THREE.BufferAttribute(packetPositions, 3));
    const packetMat = new THREE.PointsMaterial({
        color: 0x36F58B,
        size: 4.8,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending
    });
    const packetsMesh = new THREE.Points(packetsGeo, packetMat);
    globeGroup.add(packetsMesh);

    // 7. Dual Orbital HUD Data Rings
    const ringGeo1 = new THREE.RingGeometry(sphereRadius + 14, sphereRadius + 15.2, 64);
    const ringMat1 = new THREE.MeshBasicMaterial({
        color: 0x36F58B,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending
    });
    const ringMesh1 = new THREE.Mesh(ringGeo1, ringMat1);
    ringMesh1.rotation.x = Math.PI * 0.42;
    globeGroup.add(ringMesh1);

    const ringGeo2 = new THREE.RingGeometry(sphereRadius + 22, sphereRadius + 23, 64);
    const ringMat2 = new THREE.MeshBasicMaterial({
        color: 0x3985FF,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending
    });
    const ringMesh2 = new THREE.Mesh(ringGeo2, ringMat2);
    ringMesh2.rotation.x = -Math.PI * 0.32;
    ringMesh2.rotation.y = Math.PI * 0.25;
    globeGroup.add(ringMesh2);

    // 8. Ambient Particle Dust
    const particleCount = 200;
    const particleGeo = new THREE.BufferGeometry();
    const particleCoords = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount * 3; i += 3) {
        const r = 95 + Math.random() * 80;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(Math.random() * 2 - 1);
        particleCoords[i] = r * Math.sin(phi) * Math.cos(theta);
        particleCoords[i + 1] = r * Math.sin(phi) * Math.sin(theta);
        particleCoords[i + 2] = r * Math.cos(phi);
    }
    particleGeo.setAttribute('position', new THREE.BufferAttribute(particleCoords, 3));
    const particleMat = new THREE.PointsMaterial({
        color: 0x3985FF,
        size: 1.6,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending
    });
    const particleCloud = new THREE.Points(particleGeo, particleMat);
    scene.add(particleCloud);

    // 9. Interactive Drag Controls & Mouse Parallax
    let isDragging = false;
    let previousPointer = { x: 0, y: 0 };
    let dragVelocity = { x: 0, y: 0 };
    let mouseX = 0;
    let mouseY = 0;
    let targetTiltX = 0.22;
    let targetTiltY = -0.65;

    canvas.addEventListener('mousedown', (e) => {
        isDragging = true;
        previousPointer = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('mouseup', () => {
        isDragging = false;
    });

    window.addEventListener('mousemove', (e) => {
        if (isDragging) {
            const deltaX = e.clientX - previousPointer.x;
            const deltaY = e.clientY - previousPointer.y;
            dragVelocity = { x: deltaX * 0.0055, y: deltaY * 0.0055 };
            globeGroup.rotation.y += dragVelocity.x;
            globeGroup.rotation.x += dragVelocity.y;
            previousPointer = { x: e.clientX, y: e.clientY };
        } else {
            const rect = canvas.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / (rect.width || 1)) * 2 - 1;
            const y = -(((e.clientY - rect.top) / (rect.height || 1)) * 2 - 1);
            mouseX = x * 0.35;
            mouseY = y * 0.25;
        }
    });

    // Touch controls for mobile
    canvas.addEventListener('touchstart', (e) => {
        if (e.touches.length === 1) {
            isDragging = true;
            previousPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }
    }, { passive: true });

    window.addEventListener('touchend', () => {
        isDragging = false;
    });

    window.addEventListener('touchmove', (e) => {
        if (isDragging && e.touches.length === 1) {
            const deltaX = e.touches[0].clientX - previousPointer.x;
            const deltaY = e.touches[0].clientY - previousPointer.y;
            globeGroup.rotation.y += deltaX * 0.0065;
            globeGroup.rotation.x += deltaY * 0.0065;
            previousPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }
    }, { passive: true });

    // Responsive Resize Handler
    const handleResize = () => {
        if (!container || !canvas) return;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 0 && h > 0) {
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
        }
    };
    window.addEventListener('resize', handleResize);

    // 10. Animation Loop
    let clock = new THREE.Clock();
    let ripplePhase = 0;

    const animate = () => {
        requestAnimationFrame(animate);
        const delta = clock.getDelta();
        const time = clock.getElapsedTime();

        if (!isDragging) {
            // Smooth auto-rotation and inertial damping
            globeGroup.rotation.y += delta * 0.18 + dragVelocity.x * 0.92;
            globeGroup.rotation.x += dragVelocity.y * 0.92;
            dragVelocity.x *= 0.94;
            dragVelocity.y *= 0.94;
        }

        // Counter-rotating rings
        ringMesh1.rotation.z += delta * 0.07;
        ringMesh2.rotation.z -= delta * 0.05;
        particleCloud.rotation.y -= delta * 0.025;

        // Animate radar ripple at Chennai
        ripplePhase = (ripplePhase + delta * 1.2) % 1.0;
        const scaleVal = 1.0 + ripplePhase * 2.5;
        rippleMesh.scale.set(scaleVal, scaleVal, 1.0);
        rippleMat.opacity = Math.max(0, 0.85 * (1.0 - ripplePhase));

        // Animate travelling cyber packets along flight arcs
        const packetPosAttr = packetsGeo.attributes.position;
        arcCurves.forEach((curve, i) => {
            const packetT = (time * 0.35 + i / arcCurves.length) % 1.0;
            const pt = curve.getPoint(packetT);
            packetPosAttr.setXYZ(i, pt.x, pt.y, pt.z);
        });
        packetPosAttr.needsUpdate = true;

        // Parallax cursor tracking
        targetTiltX += (mouseY - targetTiltX) * 0.025;
        targetTiltY += (mouseX - targetTiltY) * 0.025;
        camera.position.x += (targetTiltY * 22 - camera.position.x) * 0.04;
        camera.position.y += (-targetTiltX * 18 - camera.position.y) * 0.04;
        camera.lookAt(0, 0, 0);

        renderer.render(scene, camera);
    };

    animate();
}

/**
 * DECORATIVE SWISS GRID CROSSHAIRS (+)
 */
function initSwissCrosshairs() {
    if (document.querySelector('.swiss-crosshair-overlay') || document.querySelector('.pointer-events-none.fixed.inset-0.z-0')) return;
    const overlay = document.createElement('div');
    overlay.className = 'swiss-crosshair-overlay pointer-events-none fixed inset-0 z-0 overflow-hidden';
    overlay.innerHTML = `
        <span style="top: 112px; left: 40px;">+</span>
        <span style="top: 112px; right: 40px;">+</span>
        <span style="top: 480px; left: 48px; color: rgba(57, 133, 255, 0.6); font-size: 16px;">+</span>
        <span style="top: 880px; right: 48px;">+</span>
        <span style="bottom: 288px; left: 40px; color: rgba(57, 133, 255, 0.6); font-size: 16px;">+</span>
        <span style="bottom: 288px; right: 40px; color: rgba(57, 133, 255, 0.6); font-size: 16px;">+</span>
    `;
    document.body.appendChild(overlay);
}

/**
 * 3D PERSPECTIVE TILT EFFECT ON CARDS ([data-tilt])
 */
function init3DTiltCards() {
    if (window.matchMedia && (window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.matchMedia('(hover: none)').matches)) {
        return;
    }
    const cards = document.querySelectorAll('[data-tilt], .swiss-track-card, .swiss-card-white, .swiss-feature-card, .tilt-card');
    cards.forEach((card) => {
        if (card.dataset.tiltInitialized) return;
        card.dataset.tiltInitialized = 'true';
        card.addEventListener('mousemove', (e) => {
            const rect = card.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;
            const centerX = rect.width / 2;
            const centerY = rect.height / 2;
            const rotateX = ((y - centerY) / centerY) * -7;
            const rotateY = ((x - centerX) / centerX) * 7;
            card.style.transform = `perspective(900px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-4px)`;
        });
        card.addEventListener('mouseleave', () => {
            card.style.transform = 'perspective(900px) rotateX(0deg) rotateY(0deg) translateY(0px)';
        });
    });
}



function initActiveNavbarRoute() {
    function updateActiveNavbarLink() {
        const rawPath = window.location.pathname.toLowerCase();
        let pageName = rawPath.split('/').filter(Boolean).pop() || 'index.html';
        if (pageName === '' || pageName === '/' || rawPath.endsWith('/')) {
            pageName = 'index.html';
        }
        pageName = pageName.split('?')[0].split('#')[0];
        if (!pageName.includes('.')) {
            pageName = pageName + '.html';
        }

        // Desktop links
        const desktopLinks = document.querySelectorAll('.swiss-nav-pill, #desktop-navbar-links a, nav.navbar .nav-link');
        desktopLinks.forEach(link => {
            const href = (link.getAttribute('href') || '').toLowerCase().split('?')[0].split('#')[0];
            let linkPage = href.split('/').filter(Boolean).pop() || '';
            if (!linkPage.includes('.') && linkPage !== '') {
                linkPage = linkPage + '.html';
            }

            const isMatch = (linkPage === pageName) ||
                            (pageName === 'index.html' && (linkPage === '' || linkPage === 'index.html'));

            if (isMatch) {
                link.classList.add('active');
                link.setAttribute('aria-current', 'page');
            } else {
                link.classList.remove('active');
                link.removeAttribute('aria-current');
            }
        });

        // Mobile drawer links
        const mobileLinks = document.querySelectorAll('#mobile-nav-drawer nav a');
        mobileLinks.forEach(link => {
            const href = (link.getAttribute('href') || '').toLowerCase().split('?')[0].split('#')[0];
            let linkPage = href.split('/').filter(Boolean).pop() || '';
            if (!linkPage.includes('.') && linkPage !== '') {
                linkPage = linkPage + '.html';
            }

            const isMatch = (linkPage === pageName) ||
                            (pageName === 'index.html' && (linkPage === '' || linkPage === 'index.html'));

            const dot = link.querySelector('.w-2.h-2, .pulse-dot');
            if (isMatch) {
                link.classList.add('bg-red-50', 'text-[#A10000]', 'font-bold');
                link.classList.remove('text-slate-700', 'bg-slate-100', 'text-slate-950');
                link.setAttribute('aria-current', 'page');
                if (dot) {
                    dot.style.backgroundColor = '#A10000';
                    dot.style.boxShadow = '0 0 8px #A10000';
                }
            } else {
                link.classList.remove('bg-red-50', 'text-[#A10000]', 'font-bold');
                link.classList.add('text-slate-700');
                link.removeAttribute('aria-current');
                if (dot) {
                    dot.style.backgroundColor = '';
                    dot.style.boxShadow = '';
                }
            }
        });
    }

    updateActiveNavbarLink();
    window.addEventListener('popstate', updateActiveNavbarLink);
}

/* ==========================================================================
   THREE.JS AMBIENT MOTION + GSAP SCROLL FADE IN/OUT + 3D INTERACTIVE BOXES
   ========================================================================== */
function isLowBandwidthOrReducedMotion() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn) {
        if (conn.saveData) return true;
        if (/^(slow-2g|2g)$/i.test(conn.effectiveType || '')) return true;
    }
    return false;
}

function scheduleThreeLazyLoad() {
    if (typeof THREE !== 'undefined') {
        initThreeMotionBackdrop();
        return;
    }
    if (isLowBandwidthOrReducedMotion() || document.querySelector('script[data-three-lazy]')) return;
    const inject = () => {
        if (typeof THREE !== 'undefined' || document.querySelector('script[data-three-lazy]')) return;
        const s = document.createElement('script');
        s.src = '/js/three.min.js';
        s.async = true;
        s.dataset.threeLazy = '1';
        s.onload = () => initThreeMotionBackdrop();
        document.body.appendChild(s);
    };
    const startIdle = () => {
        if ('requestIdleCallback' in window) {
            requestIdleCallback(inject, { timeout: 2500 });
        } else {
            setTimeout(inject, 900);
        }
    };
    if (document.readyState === 'complete') {
        startIdle();
    } else {
        window.addEventListener('load', startIdle, { once: true });
    }
}

function initThreeMotionBackdrop() {
    if (isLowBandwidthOrReducedMotion()) return;
    if (typeof THREE === 'undefined') {
        scheduleThreeLazyLoad();
        return;
    }
    if (document.getElementById('xploitx-three-bg')) return;

    try {
        const canvas = document.createElement('canvas');
        canvas.id = 'xploitx-three-bg';
        canvas.setAttribute('aria-hidden', 'true');
        document.body.prepend(canvas);

        const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'low-power' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.setSize(window.innerWidth, window.innerHeight);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
        camera.position.z = 12;

        const group = new THREE.Group();
        scene.add(group);

        const icoGeo = new THREE.IcosahedronGeometry(3.2, 1);
        const icoWire = new THREE.WireframeGeometry(icoGeo);
        const icoMat = new THREE.LineBasicMaterial({ color: 0x00D96B, transparent: true, opacity: 0.16 });
        const icoLines = new THREE.LineSegments(icoWire, icoMat);
        icoLines.position.set(4.5, 1.2, -3);
        group.add(icoLines);

        const torusGeo = new THREE.TorusGeometry(2.1, 0.03, 10, 48);
        const torusMat = new THREE.MeshBasicMaterial({ color: 0x2563EB, transparent: true, opacity: 0.16 });
        const torus = new THREE.Mesh(torusGeo, torusMat);
        torus.position.set(-4.8, -1.5, -2.5);
        group.add(torus);

        const count = window.innerWidth < 768 ? 40 : 90;
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            positions[i * 3] = (Math.random() - 0.5) * 20;
            positions[i * 3 + 1] = (Math.random() - 0.5) * 14;
            positions[i * 3 + 2] = (Math.random() - 0.5) * 8 - 2;
        }
        const pGeo = new THREE.BufferGeometry();
        pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const pMat = new THREE.PointsMaterial({ color: 0x10B981, size: 0.09, transparent: true, opacity: 0.4 });
        const points = new THREE.Points(pGeo, pMat);
        group.add(points);

        let targetX = 0, targetY = 0;
        let rafId = 0;
        window.addEventListener('pointermove', (e) => {
            targetX = ((e.clientX / window.innerWidth) - 0.5) * 0.45;
            targetY = ((e.clientY / window.innerHeight) - 0.5) * 0.45;
        }, { passive: true });

        window.addEventListener('resize', () => {
            camera.aspect = window.innerWidth / window.innerHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(window.innerWidth, window.innerHeight);
        }, { passive: true });

        function animate() {
            if (document.hidden) {
                rafId = 0;
                return;
            }
            rafId = requestAnimationFrame(animate);
            const scrollFactor = (window.scrollY || 0) * 0.0014;
            icoLines.rotation.x += 0.0022;
            icoLines.rotation.y += 0.003;
            torus.rotation.x += 0.003;
            torus.rotation.y -= 0.002;
            points.rotation.y = scrollFactor * 0.45 + targetX * 0.6;
            group.rotation.x += (targetY * 0.25 + scrollFactor * 0.2 - group.rotation.x) * 0.06;
            group.rotation.y += (targetX * 0.35 - group.rotation.y) * 0.06;
            renderer.render(scene, camera);
        }
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !rafId) animate();
        });
        animate();
    } catch (e) {}
}

function initScrollMotionGraphics() {
    if (isLowBandwidthOrReducedMotion()) return;
    if (window.innerWidth < 1024) return;

    const selectors = [
        '#about .bg-white\\/95',
        '.swiss-card-white',
        '.tilt-card',
        '.swiss-track-card',
        '.swiss-podium-card',
        '.swiss-accordion-item',
        '.swiss-gallery-item',
        '.about-patron-card',
        '.about-alliance-card',
        '.swiss-section-header-split',
        '.swiss-table-responsive',
        '.swiss-phases-chain',
        '.swiss-footer, footer'
    ];
    const targets = Array.from(document.querySelectorAll(selectors.join(',')))
        .filter((el, idx, arr) => arr.indexOf(el) === idx && !el.closest('#mobile-nav-drawer') && !el.closest('#xploitx-intro-overlay'));

    if (!targets.length) return;

    if (typeof gsap !== 'undefined' && typeof ScrollTrigger !== 'undefined') {
        gsap.registerPlugin(ScrollTrigger);
        targets.forEach((el) => {
            const isCard3D = el.hasAttribute('data-3d-flip-card');
            gsap.from(el, {
                y: isCard3D ? 18 : 12,
                duration: 0.4,
                ease: 'power2.out',
                clearProps: 'transform',
                scrollTrigger: {
                    trigger: el,
                    start: 'top 96%',
                    once: true
                }
            });
        });
        window.addEventListener('load', () => ScrollTrigger.refresh(), { once: true });
    }
}

function init3DProfileCards() {
    const cards = document.querySelectorAll('[data-3d-flip-card]');
    if (!cards.length) return;

    cards.forEach((card) => {
        card.addEventListener('click', (e) => {
            if (e.target.closest('a, button')) return;
            card.classList.toggle('is-flipped');
            const expanded = card.classList.contains('is-flipped');
            card.setAttribute('aria-pressed', expanded ? 'true' : 'false');
        });
        card.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('a, button')) {
                e.preventDefault();
                card.click();
            }
        });

        if (!window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            card.addEventListener('mousemove', (e) => {
                const rect = card.getBoundingClientRect();
                const rx = (((e.clientY - rect.top) / rect.height) - 0.5) * -12;
                const ry = (((e.clientX - rect.left) / rect.width) - 0.5) * 12;
                card.style.transform = `perspective(1000px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-4px)`;
            });
            card.addEventListener('mouseleave', () => {
                card.style.transform = '';
            });
        }
    });
}

function initXploitxMotionSuite() {
    initThreeMotionBackdrop();
    init3DProfileCards();
    initScrollMotionGraphics();
}

async function initVisitorCounter() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    let countEl = document.getElementById('site-visitor-count');
    if (!countEl) {
        const footerLinks = document.querySelector('.swiss-footer-bottom-links');
        if (footerLinks) {
            const badge = document.createElement('span');
            badge.id = 'site-visitor-badge';
            badge.title = 'Total Website Visitors';
            badge.className = 'inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-md';
            badge.innerHTML = '<i class="fas fa-eye text-emerald-600" aria-hidden="true"></i><span>Visitors:</span><span id="site-visitor-count" class="text-slate-900 font-bold">—</span>';
            footerLinks.prepend(badge);
            countEl = document.getElementById('site-visitor-count');
        }
    }
    if (!countEl) return;

    const apiBase = (window.XPLOITX_CONFIG && window.XPLOITX_CONFIG.API_BASE_URL)
        ? String(window.XPLOITX_CONFIG.API_BASE_URL).replace(/\/+$/, '')
        : '';

    const SESSION_KEY = 'xploitx_visitor_counted';
    let alreadyCounted = false;
    try {
        alreadyCounted = sessionStorage.getItem(SESSION_KEY) === '1';
    } catch (_) {}

    try {
        const endpoint = alreadyCounted
            ? `${apiBase}/api/visitors/count`
            : `${apiBase}/api/visitors/hit`;
        const res = await fetch(endpoint, {
            method: alreadyCounted ? 'GET' : 'POST',
            headers: alreadyCounted ? {} : { 'Content-Type': 'application/json' }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.visitors === 'number') {
            countEl.textContent = data.visitors.toLocaleString('en-IN');
            if (!alreadyCounted) {
                try { sessionStorage.setItem(SESSION_KEY, '1'); } catch (_) {}
            }
        }
    } catch (_) {
        // Offline / static preview fallback: leave default placeholder
    }
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initActiveNavbarRoute();
            initXploitxMotionSuite();
        });
    } else {
        initActiveNavbarRoute();
        initXploitxMotionSuite();
    }
}
