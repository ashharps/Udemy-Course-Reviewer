// ─── Scrape Queue ────────────────────────────────────────────────────────
// Ensures only MAX_CONCURRENT scraping jobs run at once.
// Extra requests wait in line instead of overwhelming the server.

const MAX_CONCURRENT = 3; // API calls are lightweight, can handle more
let activeJobs = 0;
const queue = [];

function enqueue(task) {
    return new Promise((resolve, reject) => {
        const job = { task, resolve, reject };

        if (activeJobs < MAX_CONCURRENT) {
            runJob(job);
        } else {
            const position = queue.length + 1;
            console.log(`⏳ Job queued (position ${position}, ${activeJobs} active)`);
            queue.push(job);
        }
    });
}

async function runJob(job) {
    activeJobs++;
    try {
        const result = await job.task();
        job.resolve(result);
    } catch (err) {
        job.reject(err);
    } finally {
        activeJobs--;
        // Process next in queue
        if (queue.length > 0) {
            const next = queue.shift();
            console.log(`▶️  Dequeuing next job (${queue.length} remaining)`);
            runJob(next);
        }
    }
}

function getQueueStatus() {
    return {
        active: activeJobs,
        waiting: queue.length,
        maxConcurrent: MAX_CONCURRENT,
    };
}

module.exports = { enqueue, getQueueStatus };
