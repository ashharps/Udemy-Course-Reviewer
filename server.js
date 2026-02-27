require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { enqueue, getQueueStatus } = require('./queue');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── Security Middleware ────────────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '10kb' })); // Prevent large payload attacks
app.use(express.static(path.join(__dirname, 'public')));

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// ─── Udemy API 2.0 Fields ───────────────────────────────────────────────
const API_FIELDS = [
  'title', 'headline', 'description', 'avg_rating', 'num_reviews',
  'num_subscribers', 'num_lectures', 'num_quizzes', 'content_info',
  'last_update_date', 'price', 'is_paid', 'instructional_level',
  'visible_instructors', 'image_480x270', 'rating_distribution',
  'primary_category', 'primary_subcategory',
].join(',');

// ─── Extract course slug from URL ───────────────────────────────────────
function extractSlug(url) {
  const match = url.match(/udemy\.com\/course\/([^/?#]+)/);
  return match ? match[1] : null;
}

// ─── Fetch Course Data from Udemy API 2.0 ───────────────────────────────
async function fetchCourseFromAPI(url) {
  const slug = extractSlug(url);
  if (!slug) {
    return {
      url, scraped: false,
      error: 'Invalid Udemy course URL. Could not extract course identifier.',
      errorType: 'not_found',
    };
  }

  const apiUrl = `https://www.udemy.com/api-2.0/courses/${slug}/?fields[course]=${API_FIELDS}`;

  try {
    const response = await fetch(apiUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json',
      },
    });

    if (response.status === 404) {
      return {
        url, scraped: false,
        error: 'Course not found. Please check the Udemy course link and try again.',
        errorType: 'not_found',
      };
    }

    if (response.status === 403 || response.status === 429) {
      return {
        url, scraped: false,
        error: 'Server is busy. Please try again in a moment.',
        errorType: 'rate_limited',
      };
    }

    if (!response.ok) {
      return {
        url, scraped: false,
        error: 'Something went wrong. Please try again.',
        errorType: 'server_error',
      };
    }

    const data = await response.json();

    // Map API response to our course data format
    const instructor = data.visible_instructors?.[0]?.display_name
      || data.visible_instructors?.[0]?.title
      || 'Unknown Instructor';

    const description = (data.description || '')
      .replace(/<[^>]*>/g, '')
      .substring(0, 300);

    return {
      url,
      scraped: true,
      title: data.title || 'Unknown Course',
      subtitle: (data.headline || '').substring(0, 200),
      instructor,
      rating: Math.round((data.avg_rating || 0) * 10) / 10,
      ratingsCount: data.num_reviews || 0,
      totalStudents: data.num_subscribers || 0,
      price: data.price || (data.is_paid ? 'Paid' : 'Free'),
      originalPrice: '',
      lastUpdated: data.last_update_date || '',
      language: '',
      learnItems: [],
      totalSections: 0,
      totalLectures: data.num_lectures || 0,
      totalDuration: data.content_info || '',
      level: data.instructional_level || '',
      image: data.image_480x270 || '',
      description,
      reviews: [],
      ratingDistribution: data.rating_distribution || [],
      category: data.primary_category?.title || '',
      subcategory: data.primary_subcategory?.title || '',
    };
  } catch (err) {
    console.error(`API error for ${slug}:`, err.message);

    if (err.message.includes('fetch') || err.message.includes('ENOTFOUND')) {
      return {
        url, scraped: false,
        error: 'Could not reach Udemy. Check your internet connection.',
        errorType: 'network_error',
      };
    }

    return {
      url, scraped: false,
      error: 'Failed to fetch course data. Please try again.',
      errorType: 'server_error',
    };
  }
}

// ─── Scoring Algorithm ──────────────────────────────────────────────────
// Weights:
//   Rating (35%)     — absolute quality signal from 0-5 scale
//   Engagement (20%) — % of students who bothered to rate (high = strong signal)
//   Reach (15%)      — total students, log-scaled (diminishing returns)
//   Content (15%)    — lecture count with diminishing returns (200 isn't 2x better than 100)
//   Recency (10%)    — how recently updated, gentler penalty curve
//   Value (5%)       — price efficiency (lower price per lecture = better)
//
function scoreCourses(courses) {
  const valid = courses.filter((c) => c.scraped);
  if (valid.length === 0) return courses;

  // ── Precompute maximums for relative normalization ──
  const maxStudents = Math.max(...valid.map((c) => c.totalStudents || 0), 1);
  const maxLectures = Math.max(...valid.map((c) => c.totalLectures || 0), 1);

  courses.forEach((course) => {
    if (!course.scraped) {
      course.score = 0;
      course.scoreBreakdown = {};
      return;
    }

    // ━━ 1. RATING (35%) ━━
    const rawRating = course.rating || 0;
    const ratingScore = Math.min(100, Math.max(0,
      rawRating >= 4.5 ? 80 + (rawRating - 4.5) * 40 :
        rawRating >= 4.0 ? 60 + (rawRating - 4.0) * 40 :
          rawRating >= 3.5 ? 35 + (rawRating - 3.5) * 50 :
            rawRating * 10
    ));

    // ━━ 2. ENGAGEMENT (20%) ━━
    const students = course.totalStudents || 1;
    const ratings = course.ratingsCount || 0;
    const engagementRatio = ratings / students;
    const engagementScore = Math.min(100, Math.max(0,
      engagementRatio >= 0.05 ? 100 :
        engagementRatio >= 0.01 ? 50 + (engagementRatio - 0.01) / 0.04 * 50 :
          engagementRatio * 5000
    ));

    // ━━ 3. REACH (15%) ━━
    const reachScore = maxStudents > 1
      ? (Math.log10(students + 1) / Math.log10(maxStudents + 1)) * 100
      : 50;

    // ━━ 4. CONTENT DEPTH (15%) ━━
    const lectures = course.totalLectures || 0;
    const contentScore = maxLectures > 0
      ? Math.min(100, (Math.sqrt(lectures) / Math.sqrt(maxLectures)) * 100)
      : 50;

    // ━━ 5. RECENCY (10%) ━━
    // Supports both "YYYY-MM-DD" (API) and "MM/YYYY" (old scraper) formats
    let recencyScore = 50;
    if (course.lastUpdated) {
      let monthsAgo = null;

      // API format: "2026-02-19"
      const isoMatch = course.lastUpdated.match(/(\d{4})-(\d{2})-(\d{2})/);
      if (isoMatch) {
        const updateDate = new Date(course.lastUpdated);
        monthsAgo = (Date.now() - updateDate.getTime()) / (1000 * 60 * 60 * 24 * 30);
      }

      // Old scraper format: "1/2026"
      if (monthsAgo === null) {
        const dm = course.lastUpdated.match(/(\d{1,2})\/(\d{4})/);
        if (dm) {
          monthsAgo =
            (new Date().getFullYear() - parseInt(dm[2])) * 12 +
            (new Date().getMonth() + 1 - parseInt(dm[1]));
        }
      }

      if (monthsAgo !== null) {
        recencyScore = Math.max(20, Math.min(100, 100 - monthsAgo * 2));
      }
    }

    // ━━ 6. VALUE (5%) ━━
    let valueScore = 75;
    const priceNum = parseFloat((course.price || '').replace(/[^0-9.]/g, ''));
    if (!priceNum || priceNum === 0) {
      valueScore = 100;
    } else if (lectures > 0) {
      const pricePerLecture = priceNum / lectures;
      valueScore = Math.max(20, Math.min(100, 100 - pricePerLecture * 0.7));
    }

    // ━━ WEIGHTED TOTAL ━━
    const total =
      ratingScore * 0.35 +
      engagementScore * 0.20 +
      reachScore * 0.15 +
      contentScore * 0.15 +
      recencyScore * 0.10 +
      valueScore * 0.05;

    course.score = Math.round(total * 10) / 10;
    course.scoreBreakdown = {
      rating: Math.round(ratingScore * 10) / 10,
      engagement: Math.round(engagementScore * 10) / 10,
      reach: Math.round(reachScore * 10) / 10,
      content: Math.round(contentScore * 10) / 10,
      recency: Math.round(recencyScore * 10) / 10,
      value: Math.round(valueScore * 10) / 10,
    };
  });

  // ── Determine winner ──
  let maxScore = -1;
  let winnerIdx = -1;
  courses.forEach((c, i) => {
    c.isWinner = false;
    if (c.score > maxScore) {
      maxScore = c.score;
      winnerIdx = i;
    }
  });
  if (winnerIdx >= 0) courses[winnerIdx].isWinner = true;

  return courses;
}

// ─── API Route ──────────────────────────────────────────────────────────
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || '';

app.post('/api/scrape', async (req, res) => {
  const { urls, captchaToken } = req.body;

  // ── Verify Turnstile CAPTCHA ──
  if (!captchaToken) {
    return res.status(400).json({ error: 'CAPTCHA verification required. Please complete the challenge.' });
  }

  try {
    const captchaRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: TURNSTILE_SECRET,
        response: captchaToken,
      }),
    });
    const captchaData = await captchaRes.json();
    if (!captchaData.success) {
      return res.status(403).json({ error: 'CAPTCHA verification failed. Please try again.' });
    }
  } catch (err) {
    console.error('Turnstile verification error:', err.message);
    // Allow through if Turnstile itself is down
  }

  if (!urls || !Array.isArray(urls) || urls.length < 2) {
    return res.status(400).json({ error: 'Please provide at least 2 Udemy course URLs.' });
  }

  // Cap at 3 URLs max
  const validUrls = urls
    .slice(0, 3)
    .map(u => (typeof u === 'string' ? u.trim() : ''))
    .filter((u) => u && u.includes('udemy.com/course/'));
  if (validUrls.length < 2) {
    return res.status(400).json({ error: 'Please provide at least 2 valid Udemy course URLs.' });
  }

  try {
    // Fetch all URLs from Udemy API (through queue)
    const results = await enqueue(async () => {
      const fetchResults = [];
      for (const url of validUrls) {
        console.log(`🌐 Fetching from API: ${extractSlug(url)}`);
        const result = await fetchCourseFromAPI(url);
        fetchResults.push(result);

        // Small delay between API calls to be polite
        if (validUrls.length > 1) {
          await new Promise(r => setTimeout(r, 500));
        }
      }
      return fetchResults;
    });

    const scored = scoreCourses(results);
    res.json({ courses: scored });
  } catch (err) {
    console.error('Error:', err);
    res.status(500).json({ error: 'Failed to process courses. Please try again.' });
  }
});

// ─── Queue Status Endpoint ──────────────────────────────────────────────
app.get('/api/queue-status', (req, res) => {
  res.json(getQueueStatus());
});

// ─── 404 Handler ────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// ─── Start ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`🚀 Udemy Course Reviewer running at http://localhost:${PORT}`);
});
