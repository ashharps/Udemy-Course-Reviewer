/* ═══════════════════════════════════════════════════════════════════════════
   UDEMY COURSE REVIEWER — Frontend Logic
   ═══════════════════════════════════════════════════════════════════════════ */

// ─── DOM References ─────────────────────────────────────────────────────
const inputSection = document.getElementById('inputSection');
const loadingSection = document.getElementById('loadingSection');
const resultsSection = document.getElementById('resultsSection');
const revealSection = document.getElementById('revealSection');
const courseCards = document.getElementById('courseCards');
const errorMsg = document.getElementById('errorMsg');
const winnerBanner = document.getElementById('winnerBanner');
const winnerTitle = document.getElementById('winnerTitle');
const progressBar = document.getElementById('progressBar');
const progressText = document.getElementById('progressText');
const compareBtn = document.getElementById('compareBtn');

// ─── Cloudflare Turnstile CAPTCHA ───────────────────────────────────────
let captchaToken = null;

function onCaptchaSuccess(token) {
  captchaToken = token;
  compareBtn.disabled = false;
}

function onCaptchaExpired() {
  captchaToken = null;
  compareBtn.disabled = true;
}

// ─── Validation ─────────────────────────────────────────────────────────
function isValidUdemyUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes('udemy.com') && parsed.pathname.includes('/course/');
  } catch {
    return false;
  }
}

// ─── Real-Time Progress Bar ─────────────────────────────────────────────
let progressInterval;
let progressValue = 0;

function startProgressBar(numCourses) {
  progressValue = 0;
  const totalEstimatedMs = numCourses * 2000; // ~2s per course via API
  const stepMs = 100;
  const steps = totalEstimatedMs / stepMs;
  const increment = 90 / steps;

  const messages = [
    { at: 0, text: 'Connecting to Udemy API…' },
    { at: 20, text: 'Fetching course data…' },
    { at: 45, text: 'Analyzing ratings & reviews…' },
    { at: 70, text: 'Computing scores…' },
    { at: 85, text: 'Crowning the winner…' },
  ];

  updateProgress(0, messages[0].text);

  progressInterval = setInterval(() => {
    progressValue = Math.min(progressValue + increment, 90);
    const msg = [...messages].reverse().find(m => progressValue >= m.at);
    updateProgress(progressValue, msg ? msg.text : '');
  }, stepMs);
}

function updateProgress(pct, text) {
  if (progressBar) progressBar.style.width = `${pct}%`;
  if (progressText && text) progressText.textContent = text;
}

function completeProgress() {
  clearInterval(progressInterval);
  updateProgress(100, '✅ Analysis complete!');
}

function stopProgress() {
  clearInterval(progressInterval);
}

// ─── Main Compare Handler ───────────────────────────────────────────────
async function handleCompare() {
  const url1 = document.getElementById('url1').value.trim();
  const url2 = document.getElementById('url2').value.trim();
  const url3 = document.getElementById('url3').value.trim();

  // Validate
  errorMsg.textContent = '';
  const urls = [url1, url2, url3].filter(u => u !== '');

  if (urls.length < 2) {
    errorMsg.textContent = 'Please enter at least 2 course URLs to compare.';
    return;
  }

  for (const u of urls) {
    if (!isValidUdemyUrl(u)) {
      errorMsg.textContent = `Invalid URL: "${u.substring(0, 50)}…" — Must be a Udemy course link.`;
      return;
    }
  }

  // Validate CAPTCHA
  if (!captchaToken) {
    errorMsg.textContent = 'Please complete the CAPTCHA verification first.';
    return;
  }

  // Show loading with progress bar
  inputSection.style.display = 'none';
  loadingSection.style.display = 'block';
  resultsSection.style.display = 'none';
  revealSection.style.display = 'none';
  startProgressBar(urls.length);

  try {
    const response = await fetch('/api/scrape', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls, captchaToken }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Something went wrong');
    }

    completeProgress();

    // Sort courses by score (highest first), failed courses go to the end
    data.courses.sort((a, b) => {
      if (a.scraped && !b.scraped) return -1;
      if (!a.scraped && b.scraped) return 1;
      return (b.score || 0) - (a.score || 0);
    });

    // Check if enough courses were successfully fetched
    const successCount = data.courses.filter(c => c.scraped).length;
    const failedCourses = data.courses.filter(c => !c.scraped);
    const hasRateLimitError = failedCourses.some(c => c.errorType === 'rate_limited');

    if (successCount < 2) {
      stopProgress();

      if (hasRateLimitError) {
        // Rate-limited → show randomize fallback
        setTimeout(() => {
          loadingSection.style.display = 'none';
          showRandomizeFallback(urls, 'Server is busy. Please try again in a moment.');
        }, 600);
      } else {
        // Invalid courses → go back to input with error
        const failedMsgs = failedCourses
          .map(c => `• ${escapeHtml(c.error || 'Unknown error')}`)
          .join('<br>');

        setTimeout(() => {
          loadingSection.style.display = 'none';
          inputSection.style.display = 'block';
          errorMsg.innerHTML = successCount === 0
            ? `<strong>Could not fetch any courses:</strong><br>${failedMsgs}`
            : `<strong>Need at least 2 valid courses to compare:</strong><br>${failedMsgs}`;
        }, 600);
      }
      return;
    }

    // Save to localStorage for persistence
    localStorage.setItem('udemyShowdownResults', JSON.stringify(data.courses));

    // Brief pause so user sees 100% completion
    setTimeout(() => {
      loadingSection.style.display = 'none';
      showRevealButton(data.courses);
    }, 600);

  } catch (err) {
    stopProgress();
    loadingSection.style.display = 'none';
    inputSection.style.display = 'block';

    const msg = (err.message || '').toLowerCase();
    if (msg.includes('fetch') || msg.includes('network') || msg.includes('failed to fetch')) {
      errorMsg.textContent = 'Could not connect to the server. Please check your internet connection and try again.';
    } else {
      errorMsg.textContent = err.message || 'Something went wrong. Please try again.';
    }
  }
}

// ─── Randomize Fallback (rate-limit only) ───────────────────────────────
let storedFallbackUrls = [];

function showRandomizeFallback(urls, errorText) {
  storedFallbackUrls = urls;
  const randomizeSection = document.getElementById('randomizeSection');
  const randomizeError = document.getElementById('randomizeError');

  randomizeError.textContent = errorText;
  randomizeSection.style.display = 'block';
  inputSection.style.display = 'none';
  randomizeSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function handleRandomize() {
  const urls = storedFallbackUrls;
  if (!urls || urls.length < 2) return;

  const randomizeBtn = document.getElementById('randomizeBtn');
  const slotDisplay = document.getElementById('slotDisplay');
  const randomResult = document.getElementById('randomResult');

  randomizeBtn.disabled = true;
  randomizeBtn.style.opacity = '0.6';
  slotDisplay.style.display = 'block';
  randomResult.style.display = 'none';

  // Extract course names from URLs
  const courseNames = urls.map(u => {
    const slug = u.match(/\/course\/([^/?#]+)/)?.[1] || 'course';
    return slug
      .replace(/-/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());
  });

  // Slot machine animation
  let tick = 0;
  const totalTicks = 20;
  const slotText = document.getElementById('slotText');

  const slotInterval = setInterval(() => {
    tick++;
    const idx = tick % courseNames.length;
    slotText.textContent = courseNames[idx];
    slotText.style.transform = `scale(${1 + Math.random() * 0.1})`;

    if (tick >= totalTicks) {
      clearInterval(slotInterval);

      const winnerIdx = Math.floor(Math.random() * urls.length);
      const winnerUrl = urls[winnerIdx];
      const winnerName = courseNames[winnerIdx];

      slotText.textContent = winnerName;
      slotText.style.transform = 'scale(1)';

      setTimeout(() => {
        slotDisplay.style.display = 'none';
        randomResult.style.display = 'block';
        document.getElementById('randomWinnerName').textContent = winnerName;
        document.getElementById('randomWinnerLink').href = winnerUrl;
        window.open('https://bitli.in/4sw9dPj', '_blank');
      }, 500);
    }
  }, 80 + tick * 5);
}


// ─── Show Reveal Winner Button ──────────────────────────────────────────
function showRevealButton(courses) {
  revealSection.style.display = 'block';
  revealSection.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const revealBtn = document.getElementById('revealBtn');
  revealBtn.onclick = () => {
    revealSection.style.display = 'none';
    renderResults(courses);

    // Open affiliate link in new tab (sets coupon cookie on Udemy)
    window.open('https://bitli.in/4sw9dPj', '_blank');
  };
}

// ─── Render Results ─────────────────────────────────────────────────────
function renderResults(courses) {
  resultsSection.style.display = 'block';
  courseCards.innerHTML = '';

  // Winner announcement
  const winner = courses.find(c => c.isWinner);
  if (winner && winner.scraped) {
    winnerTitle.textContent = winner.title;
    winnerBanner.style.display = 'flex';
  } else {
    winnerBanner.style.display = 'none';
  }

  // Render cards (already sorted by score)
  courses.forEach((course, idx) => {
    if (!course.scraped) {
      courseCards.innerHTML += renderErrorCard(course, idx);
      return;
    }
    courseCards.innerHTML += renderCourseCard(course, idx);
  });

  // Animate score circles after DOM is ready
  requestAnimationFrame(() => {
    courses.forEach((course, idx) => {
      if (course.scraped) {
        animateScoreCircle(idx, course.score);
        animateScoreBars(idx, course.scoreBreakdown);
      }
    });
  });

  // Scroll to results
  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─── Render Single Course Card ──────────────────────────────────────────
function renderCourseCard(course, idx) {
  const isWinner = course.isWinner;
  const colorMap = ['var(--mint)', 'var(--blue)', 'var(--orange)'];
  const scoreColor = isWinner ? 'var(--mint)' : colorMap[idx] || 'var(--pink)';
  const circumference = 2 * Math.PI * 34;
  const rankLabel = idx === 0 ? '🥇' : idx === 1 ? '🥈' : '🥉';

  const starsHtml = renderStars(course.rating);

  return `
    <div class="course-card ${isWinner ? 'winner' : ''}">
      ${isWinner ? '<div class="winner-tag">🏆 Winner</div>' : ''}

      <div class="card-rank">${rankLabel} #${idx + 1}</div>

      <div class="course-thumbnail">
        ${course.image
      ? `<img src="${escapeHtml(course.image)}" alt="${escapeHtml(course.title)}" loading="lazy" onerror="this.parentElement.innerHTML='<div class=\\'thumbnail-skeleton\\'></div>'" />`
      : '<div class="thumbnail-skeleton"></div>'
    }
      </div>

      <div class="card-header">
        <h3 class="course-title">${escapeHtml(course.title)}</h3>
        <p class="course-instructor">by ${escapeHtml(course.instructor)}</p>
      </div>

      <div class="score-section">
        <div class="score-circle">
          <svg viewBox="0 0 80 80">
            <circle class="bg" cx="40" cy="40" r="34" />
            <circle class="progress" cx="40" cy="40" r="34"
              stroke="${scoreColor}"
              stroke-dasharray="${circumference}"
              stroke-dashoffset="${circumference}"
              data-score-idx="${idx}" />
          </svg>
          <div class="score-text" id="scoreText-${idx}">0</div>
        </div>
        <div class="score-details">
          <div class="score-label">Score Breakdown</div>
          ${renderScoreBars(course.scoreBreakdown, idx, scoreColor)}
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat">
          <div class="stat-value">${starsHtml} ${course.rating.toFixed(1)}</div>
          <div class="stat-label">Rating</div>
        </div>
        <div class="stat">
          <div class="stat-value">${formatNumber(course.ratingsCount)}</div>
          <div class="stat-label">Ratings</div>
        </div>
        <div class="stat">
          <div class="stat-value">${formatNumber(course.totalStudents)}</div>
          <div class="stat-label">Students</div>
        </div>
        <div class="stat">
          <div class="stat-value">${course.price}</div>
          <div class="stat-label">Price</div>
        </div>
        <div class="stat">
          <div class="stat-value">${course.totalLectures || '—'}</div>
          <div class="stat-label">Lectures</div>
        </div>
        <div class="stat">
          <div class="stat-value">${course.lastUpdated || '—'}</div>
          <div class="stat-label">Updated</div>
        </div>
      </div>

      <div class="card-footer">
        <a href="${course.url}" target="_blank" rel="noopener">View on Udemy →</a>
      </div>
    </div>
  `;
}

// ─── Render Error Card ──────────────────────────────────────────────────
function renderErrorCard(course, idx) {
  return `
    <div class="course-card error-card">
      <div class="error-content">
        <div class="error-icon">⚠️</div>
        <h3>Couldn't fetch this course</h3>
        <p>${escapeHtml(course.error || 'Unknown error')}</p>
        <p style="margin-top:8px;font-size:12px;word-break:break-all;opacity:0.4;">${escapeHtml(course.url)}</p>
      </div>
    </div>
  `;
}

// ─── Score Bars ─────────────────────────────────────────────────────────
function renderScoreBars(breakdown, idx, color) {
  if (!breakdown) return '';
  const labels = {
    rating: 'Rating',
    engagement: 'Engage',
    reach: 'Reach',
    content: 'Content',
    recency: 'Recency',
    value: 'Value',
  };

  return Object.entries(labels).map(([key, label]) => {
    const val = breakdown[key] || 0;
    return `
      <div class="score-bar-row">
        <span class="score-bar-label">${label}</span>
        <div class="score-bar">
          <div class="score-bar-fill" id="bar-${idx}-${key}" style="width:0%;background-color:${color};"></div>
        </div>
      </div>
    `;
  }).join('');
}

// ─── Animate Score Circle ───────────────────────────────────────────────
function animateScoreCircle(idx, score) {
  const circumference = 2 * Math.PI * 34;
  const circle = document.querySelector(`[data-score-idx="${idx}"]`);
  const text = document.getElementById(`scoreText-${idx}`);

  if (!circle || !text) return;

  const offset = circumference - (score / 100) * circumference;
  setTimeout(() => {
    circle.style.strokeDashoffset = offset;
  }, 100);

  // Count up animation
  let current = 0;
  const step = score / 40;
  const interval = setInterval(() => {
    current += step;
    if (current >= score) {
      current = score;
      clearInterval(interval);
    }
    text.textContent = Math.round(current);
  }, 25);
}

// ─── Animate Score Bars ─────────────────────────────────────────────────
function animateScoreBars(idx, breakdown) {
  if (!breakdown) return;
  Object.entries(breakdown).forEach(([key, val]) => {
    const bar = document.getElementById(`bar-${idx}-${key}`);
    if (bar) {
      setTimeout(() => {
        bar.style.width = `${Math.min(val, 100)}%`;
      }, 300);
    }
  });
}

// ─── Utilities ──────────────────────────────────────────────────────────
function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatNumber(num) {
  if (!num) return '—';
  if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
  return num.toString();
}

function renderStars(rating) {
  if (!rating) return '';
  const full = Math.floor(rating);
  const half = rating - full >= 0.5;
  let stars = '';
  for (let i = 0; i < full; i++) stars += '★';
  if (half) stars += '½';
  return `<span style="color:#e8a835;">${stars}</span>`;
}

// ─── Reset App ──────────────────────────────────────────────────────────
function resetApp() {
  resultsSection.style.display = 'none';
  revealSection.style.display = 'none';
  document.getElementById('randomizeSection').style.display = 'none';
  inputSection.style.display = 'block';
  courseCards.innerHTML = '';
  errorMsg.textContent = '';
  localStorage.removeItem('udemyShowdownResults');

  // Reset CAPTCHA
  captchaToken = null;
  compareBtn.disabled = true;
  if (typeof turnstile !== 'undefined') {
    turnstile.reset();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ─── Restore results on page load (persist across refresh) ──────────────
window.addEventListener('DOMContentLoaded', () => {
  const saved = localStorage.getItem('udemyShowdownResults');
  if (saved) {
    try {
      const courses = JSON.parse(saved);
      if (courses && courses.length >= 2) {
        inputSection.style.display = 'none';
        renderResults(courses);
      }
    } catch {
      localStorage.removeItem('udemyShowdownResults');
    }
  }
});
