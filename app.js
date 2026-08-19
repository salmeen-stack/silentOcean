(() => {
  'use strict';

  // ============================================================
  // CORE SMOOTH INTERPOLATION CONSTANTS & SECURITY CONFIG
  // ============================================================
  const LERP_FACTOR = 0.15;
  const CONCURRENCY_LIMIT = 4; // Keeps network pipe free and low-latency

  const canvas = document.getElementById('cinema-canvas');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  const stageContainer = document.getElementById('stage-container');
  const spacer = document.getElementById('cinema-scroll-spacer');
  const hud1 = document.getElementById('hud-phase-1');
  const hud2 = document.getElementById('hud-phase-2');
  const navbar = document.getElementById('navbar');
  const floatingDock = document.getElementById('floating-dock');

  const dockPhaseTitle = document.getElementById('dock-phase-title');
  const dockStatusLabel = document.getElementById('dock-status-label');
  const dockTimelineFill = document.getElementById('dock-timeline-fill');

  // Dual Source Configuration
  const sources = {
    webview: {
      folder: 'webview',
      prefix: 'ezgif-frame-',
      ext: '.jpg',
      totalFrames: 300,
      frames: new Array(300),
      loaded: new Array(300).fill(false),
      loading: new Array(300).fill(false)
    },
    mobileview: {
      folder: 'mobileview',
      prefix: 'ezgif-frame-',
      ext: '.jpg',
      totalFrames: 238,
      frames: new Array(238),
      loaded: new Array(238).fill(false),
      loading: new Array(238).fill(false)
    }
  };

  let activeSourceKey = 'webview';
  let currentFrame = 0;
  let targetFrame = 0;
  let lastRenderedIndex = -1;

  // Background loading queue
  let activeDownloads = 0;
  const pendingQueue = [];

  function isMobileViewport() {
    return window.innerWidth < 768 || window.innerHeight > window.innerWidth;
  }

  function getActiveSource() {
    return sources[activeSourceKey];
  }

  function getFrameUrl(src, index) {
    const num = String(index + 1).padStart(3, '0');
    return `${src.folder}/${src.prefix}${num}${src.ext}`;
  }

  function drawCoverImage(img) {
    if (!img || !img.complete || img.naturalWidth === 0) return;
    const cw = canvas.width;
    const ch = canvas.height;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;

    const scale = Math.max(cw / iw, ch / ih);
    const nw = iw * scale;
    const nh = ih * scale;
    const nx = (cw - nw) * 0.5;
    const ny = (ch - nh) * 0.5;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, iw, ih, nx, ny, nw, nh);
  }

  function getBestAvailableFrame(src, index) {
    if (src.loaded[index] && src.frames[index]) {
      return src.frames[index];
    }
    // Search nearest loaded frame
    for (let offset = 1; offset < src.totalFrames; offset++) {
      const prev = index - offset;
      const next = index + offset;
      if (prev >= 0 && src.loaded[prev] && src.frames[prev]) return src.frames[prev];
      if (next < src.totalFrames && src.loaded[next] && src.frames[next]) return src.frames[next];
    }
    return null;
  }

  function render(frameIndex) {
    const src = getActiveSource();
    const idx = Math.max(0, Math.min(src.totalFrames - 1, Math.round(frameIndex)));
    if (idx === lastRenderedIndex) return;

    const img = getBestAvailableFrame(src, idx);
    if (img) {
      drawCoverImage(img);
      lastRenderedIndex = idx;
    }
  }

  // ============================================================
  // PROGRESSIVE TIERED PRELOADER: FAST, SMOOTH, RESILIENT OVER INTERNET
  // ============================================================
  function loadSingleFrame(srcKey, index, priority = false, onLoaded = null) {
    const src = sources[srcKey];
    if (src.loaded[index] || src.loading[index]) {
      if (src.loaded[index] && onLoaded) onLoaded(src.frames[index]);
      return;
    }

    if (!priority && activeDownloads >= CONCURRENCY_LIMIT) {
      if (!pendingQueue.some(item => item.srcKey === srcKey && item.index === index)) {
        pendingQueue.push({ srcKey, index, onLoaded });
      }
      return;
    }

    src.loading[index] = true;
    activeDownloads++;

    const img = new Image();
    img.decoding = 'async';
    img.src = getFrameUrl(src, index);
    src.frames[index] = img;

    const finalize = () => {
      src.loaded[index] = true;
      src.loading[index] = false;
      activeDownloads = Math.max(0, activeDownloads - 1);

      if (onLoaded) onLoaded(img);

      // Process next in queue
      if (pendingQueue.length > 0) {
        const next = pendingQueue.shift();
        loadSingleFrame(next.srcKey, next.index, false, next.onLoaded);
      }
    };

    img.onload = finalize;
    img.onerror = finalize; // Fail gracefully
  }

  function preloadTiered(srcKey, onFirstLoaded) {
    const src = sources[srcKey];

    // TIER 1: Load Hero First Frame Immediately (0ms LCP)
    loadSingleFrame(srcKey, 0, true, (firstImg) => {
      if (srcKey === activeSourceKey && onFirstLoaded) {
        onFirstLoaded(firstImg);
      }

      // TIER 2: Load Keyframes every 4th frame for instant smooth scrubability
      const step = 4;
      for (let i = step; i < src.totalFrames; i += step) {
        loadSingleFrame(srcKey, i, true);
      }

      // TIER 3: Fill intermediate frames in background idle time
      if ('requestIdleCallback' in window) {
        window.requestIdleCallback(() => queueRemainingFrames(srcKey), { timeout: 2000 });
      } else {
        setTimeout(() => queueRemainingFrames(srcKey), 100);
      }
    });
  }

  function queueRemainingFrames(srcKey) {
    const src = sources[srcKey];
    for (let i = 1; i < src.totalFrames; i++) {
      if (!src.loaded[i] && !src.loading[i]) {
        loadSingleFrame(srcKey, i, false);
      }
    }
  }

  // Prioritize frames around user's current scroll position on demand
  function prioritizeSurroundingFrames(centerIndex) {
    const srcKey = activeSourceKey;
    const src = sources[srcKey];
    const range = 8;
    const start = Math.max(0, Math.floor(centerIndex) - range);
    const end = Math.min(src.totalFrames - 1, Math.floor(centerIndex) + range);

    for (let i = start; i <= end; i++) {
      if (!src.loaded[i] && !src.loading[i]) {
        loadSingleFrame(srcKey, i, true);
      }
    }
  }

  function updateActiveSource() {
    const newKey = isMobileViewport() ? 'mobileview' : 'webview';
    if (newKey !== activeSourceKey) {
      activeSourceKey = newKey;
      lastRenderedIndex = -1;
      preloadTiered(activeSourceKey, () => render(currentFrame));
    }
  }

  function handleResize() {
    updateActiveSource();

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);

    lastRenderedIndex = -1;
    render(currentFrame);
    updateScroll();
  }

  function updateScroll() {
    const src = getActiveSource();
    const scrollY = window.scrollY || window.pageYOffset || 0;

    const spacerH = spacer ? spacer.offsetHeight : window.innerHeight * 4.8;
    const maxScroll = Math.max(1, spacerH);
    const progress = Math.max(0, scrollY / maxScroll);

    // Hide fixed stage behind solid opaque white page once user enters editorial sections
    if (stageContainer) {
      stageContainer.classList.toggle('stage-hidden', scrollY > spacerH + 100);
    }

    // Frame timeline mapping:
    // 0.00 -> 0.80 : plays continuously from frame 0 to frame (totalFrames - 1)
    // 0.80 -> 1.00 : firmly locks on the final frame so the user enjoys the complete finale
    const PLAY_END = 0.80;
    if (progress <= PLAY_END) {
      const videoProg = progress / PLAY_END;
      targetFrame = videoProg * (src.totalFrames - 1);
    } else {
      targetFrame = src.totalFrames - 1;
    }

    // Prioritize loading frames surrounding the target position
    prioritizeSurroundingFrames(targetFrame);

    if (navbar) {
      navbar.classList.toggle('scrolled', scrollY > 60);
    }

    // Phase 1 HUD: Fades out and lifts up between 0.05 and 0.32
    if (hud1) {
      const hud1Opacity = Math.max(0, Math.min(1, 1 - ((progress - 0.05) / 0.25)));
      const hud1Lift = Math.min(60, progress * 150);
      hud1.style.opacity = hud1Opacity;
      hud1.style.transform = `translate3d(0, -${hud1Lift}px, 0)`;
      hud1.style.pointerEvents = hud1Opacity < 0.2 ? 'none' : 'auto';
    }

    // Phase 2 HUD: Enters between 0.42 and 0.75, stays firmly in place through the end of the video
    if (hud2) {
      const hud2Enter = Math.max(0, Math.min(1, (progress - 0.42) / 0.28));
      hud2.style.opacity = hud2Enter;
      hud2.style.transform = `translate3d(0, ${(1 - hud2Enter) * 35}px, 0)`;
      hud2.style.pointerEvents = hud2Enter < 0.2 ? 'none' : 'auto';
    }

    // Floating Dock Scrubber: Updates timeline bar
    if (dockTimelineFill) {
      const displayProg = Math.min(1, progress / PLAY_END);
      dockTimelineFill.style.width = `${(displayProg * 100).toFixed(1)}%`;
    }

    // Floating dock hides when scrolling into the editorial content below
    if (floatingDock) {
      floatingDock.classList.toggle('hidden', progress > 0.95);
    }

    // Dynamic phase captions
    if (dockPhaseTitle && dockStatusLabel) {
      if (progress < 0.38) {
        dockPhaseTitle.textContent = '01 // AIR FREIGHT';
        dockStatusLabel.textContent = 'AIR CORRIDOR';
      } else if (progress < 0.75) {
        dockPhaseTitle.textContent = '02 // OCEAN VESSEL';
        dockStatusLabel.textContent = 'MARITIME CONVERGENCE';
      } else {
        dockPhaseTitle.textContent = '03 // PORT TO ROAD';
        dockStatusLabel.textContent = 'DAR ES SALAAM DISPATCH';
      }
    }

    // Fast-scroll safety: Instantly reveal any element currently near the viewport
    checkPendingReveals();
  }

  function animate() {
    const diff = targetFrame - currentFrame;
    if (Math.abs(diff) > 0.001) {
      currentFrame += diff * LERP_FACTOR;
    } else {
      currentFrame = targetFrame;
    }

    render(currentFrame);
    requestAnimationFrame(animate);
  }

  // ============================================================
  // INTERSECTION OBSERVER: FAST HIGH-SPEED SCROLL REVEALS
  // ============================================================
  let revealElements = [];

  function initScrollReveals() {
    revealElements = Array.from(document.querySelectorAll('.reveal-left'));
    if (!('IntersectionObserver' in window)) {
      revealElements.forEach(el => el.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver((entries, obs) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    }, {
      root: null,
      threshold: 0.05,
      rootMargin: '250px 0px 250px 0px' // Pre-load 250px ahead of scroll
    });

    revealElements.forEach(el => observer.observe(el));
  }

  function checkPendingReveals() {
    const vh = window.innerHeight;
    for (let i = 0; i < revealElements.length; i++) {
      const el = revealElements[i];
      if (!el.classList.contains('is-visible')) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= vh + 200 && rect.bottom >= -200) {
          el.classList.add('is-visible');
        }
      }
    }
  }

  // ============================================================
  // SECURITY & ANTI-XSS SANITIZATION
  // ============================================================
  function sanitizeInput(str) {
    if (typeof str !== 'string') return '';
    return str
      .replace(/<[^>]*>/g, '') // Strip HTML tags
      .replace(/[<>"'&]/g, (char) => {
        const map = { '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;', '&': '&amp;' };
        return map[char] || char;
      })
      .trim();
  }

  // ============================================================
  // USER INTERACTIONS, FAQS, MODALS & SAFE WHATSAPP HANDLERS
  // ============================================================
  const quoteModal = document.getElementById('quote-modal');
  const trackingModal = document.getElementById('tracking-modal');
  
  const openQuoteBtn = document.getElementById('open-quote-btn');
  const closeQuoteBtn = document.getElementById('close-quote-modal');
  const closeTrackingBtn = document.getElementById('close-tracking-modal');
  
  const navTrackTrigger = document.getElementById('nav-track-trigger');
  const dockTrackBtn = document.getElementById('dock-track-btn');
  const drawerQuoteTrigger = document.getElementById('drawer-quote-trigger');
  const drawerTrackTrigger = document.getElementById('drawer-track-trigger');

  const aboutQuoteBtn = document.getElementById('about-quote-btn');
  const kipatoJoinBtn = document.getElementById('kipato-join-btn');

  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileDrawer = document.getElementById('mobile-drawer');
  const drawerCloseBtn = document.getElementById('drawer-close-btn');

  const quoteForm = document.getElementById('quote-form');
  const trackingForm = document.getElementById('tracking-form');
  const mainContactForm = document.getElementById('main-contact-form');
  const trackingResultPanel = document.getElementById('tracking-result-panel');
  const toastPopup = document.getElementById('toast-popup');

  function openModal(modal) {
    if (modal) modal.classList.add('open');
  }

  function closeModal(modal) {
    if (modal) modal.classList.remove('open');
  }

  function showToast(msg) {
    if (toastPopup) {
      if (msg) toastPopup.querySelector('p').textContent = msg;
      toastPopup.classList.add('show');
      setTimeout(() => toastPopup.classList.remove('show'), 5000);
    }
  }

  // Quote Triggers
  if (openQuoteBtn) openQuoteBtn.addEventListener('click', () => openModal(quoteModal));
  if (aboutQuoteBtn) aboutQuoteBtn.addEventListener('click', () => openModal(quoteModal));
  if (kipatoJoinBtn) kipatoJoinBtn.addEventListener('click', () => openModal(quoteModal));
  if (drawerQuoteTrigger) {
    drawerQuoteTrigger.addEventListener('click', () => {
      if (mobileDrawer) mobileDrawer.classList.remove('open');
      openModal(quoteModal);
    });
  }
  if (closeQuoteBtn) closeQuoteBtn.addEventListener('click', () => closeModal(quoteModal));

  // Tracking Triggers
  if (navTrackTrigger) navTrackTrigger.addEventListener('click', () => openModal(trackingModal));
  if (dockTrackBtn) dockTrackBtn.addEventListener('click', () => openModal(trackingModal));
  if (drawerTrackTrigger) {
    drawerTrackTrigger.addEventListener('click', () => {
      if (mobileDrawer) mobileDrawer.classList.remove('open');
      openModal(trackingModal);
    });
  }
  if (closeTrackingBtn) closeTrackingBtn.addEventListener('click', () => closeModal(trackingModal));

  // Mobile Drawer
  if (mobileMenuBtn && mobileDrawer) {
    mobileMenuBtn.addEventListener('click', () => mobileDrawer.classList.add('open'));
  }
  if (drawerCloseBtn && mobileDrawer) {
    drawerCloseBtn.addEventListener('click', () => mobileDrawer.classList.remove('open'));
  }

  // Smooth scroll links
  document.querySelectorAll('a[href^="#"]').forEach(link => {
    link.addEventListener('click', (e) => {
      const href = link.getAttribute('href');
      if (href && href.length > 1 && href !== '#') {
        const target = document.querySelector(href);
        if (target) {
          e.preventDefault();
          target.scrollIntoView({ behavior: 'smooth' });
          if (mobileDrawer) mobileDrawer.classList.remove('open');
        }
      }
    });
  });

  // Modal Backdrop Close
  [quoteModal, trackingModal].forEach(modal => {
    if (!modal) return;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal(quoteModal);
      closeModal(trackingModal);
      if (mobileDrawer) mobileDrawer.classList.remove('open');
    }
  });

  // FAQ Accordion
  document.querySelectorAll('.faq-question').forEach(btn => {
    btn.addEventListener('click', () => {
      const item = btn.parentElement;
      const isOpen = item.classList.contains('open');
      document.querySelectorAll('.faq-item').forEach(i => i.classList.remove('open'));
      if (!isOpen) {
        item.classList.add('open');
      }
    });
  });

  // Secure WhatsApp Quote Submission
  if (quoteForm) {
    quoteForm.addEventListener('submit', (e) => {
      e.preventDefault();
      
      // Honeypot spam check
      const honeypot = quoteForm.querySelector('input[name="website_hp"]');
      if (honeypot && honeypot.value !== '') return;

      const inputs = quoteForm.querySelectorAll('input, select');
      let origin = 'China', dest = 'Dar es Salaam', service = 'LCL', volume = '', name = '', phone = '';

      inputs.forEach(input => {
        if (input.tagName === 'SELECT') {
          if (input.options[input.selectedIndex]) {
            const val = input.options[input.selectedIndex].text;
            if (val.includes('China') || val.includes('UAE') || val.includes('India') || val.includes('Turkey') || val.includes('USA')) origin = val;
            else if (val.includes('Dar es Salaam') || val.includes('Arusha') || val.includes('Mwanza') || val.includes('Dodoma') || val.includes('Zanzibar')) dest = val;
            else service = val;
          }
        } else if (input.type === 'text' && input.placeholder.includes('CBM')) {
          volume = sanitizeInput(input.value);
        } else if (input.type === 'text') {
          name = sanitizeInput(input.value);
        } else if (input.type === 'tel') {
          phone = sanitizeInput(input.value);
        }
      });

      const message = `Hello Silent Ocean Limited! 👋\nI would like a freight quote:\n- Name: ${name}\n- Phone: ${phone}\n- Service: ${service}\n- Origin: ${origin}\n- Destination: ${dest}\n- Volume/Weight: ${volume}`;
      const waUrl = `https://wa.me/255746813813?text=${encodeURIComponent(message)}`;

      closeModal(quoteModal);
      showToast('Opening WhatsApp to connect you with our Dar es Salaam logistics team...');
      
      setTimeout(() => {
        window.open(waUrl, '_blank', 'noopener,noreferrer');
      }, 600);
    });
  }

  // Secure WhatsApp Contact Inquiry Submission
  if (mainContactForm) {
    mainContactForm.addEventListener('submit', (e) => {
      e.preventDefault();

      // Honeypot check
      const honeypot = mainContactForm.querySelector('input[name="website_hp"]');
      if (honeypot && honeypot.value !== '') return;

      const nameInput = mainContactForm.querySelector('input[type="text"]');
      const phoneInput = mainContactForm.querySelector('input[type="tel"]');
      const textInput = mainContactForm.querySelector('textarea');
      const selects = mainContactForm.querySelectorAll('select');

      const name = nameInput ? sanitizeInput(nameInput.value) : '';
      const phone = phoneInput ? sanitizeInput(phoneInput.value) : '';
      const msg = textInput ? sanitizeInput(textInput.value) : '';
      const origin = selects[0] ? selects[0].options[selects[0].selectedIndex].text : '';
      const service = selects[1] ? selects[1].options[selects[1].selectedIndex].text : '';

      const fullMsg = `Hello Silent Ocean Limited! 👋\nNew Inquiry:\n- Client: ${name}\n- Phone: ${phone}\n- Service: ${service}\n- Origin: ${origin}\n- Details: ${msg}`;
      const waUrl = `https://wa.me/255746813813?text=${encodeURIComponent(fullMsg)}`;

      showToast('Thank you! Redirecting to WhatsApp desk at GSM Towers Lumumba...');
      mainContactForm.reset();

      setTimeout(() => {
        window.open(waUrl, '_blank', 'noopener,noreferrer');
      }, 600);
    });
  }

  if (trackingForm) {
    trackingForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (trackingResultPanel) {
        trackingResultPanel.classList.add('active');
      }
    });
  }

  // ============================================================
  // SERVICE WORKER REGISTRATION (Fast Cache & Offline Support)
  // ============================================================
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js')
        .then(() => console.log('Silent Ocean SW active.'))
        .catch(err => console.warn('SW registration skipped:', err));
    });
  }

  // ============================================================
  // EVENT LISTENERS & BOOTSTRAP
  // ============================================================
  window.addEventListener('scroll', updateScroll, { passive: true });
  window.addEventListener('resize', handleResize, { passive: true });
  window.addEventListener('orientationchange', handleResize, { passive: true });

  activeSourceKey = isMobileViewport() ? 'mobileview' : 'webview';
  preloadTiered(activeSourceKey);

  handleResize();
  updateScroll();
  initScrollReveals();
  requestAnimationFrame(animate);
})();
