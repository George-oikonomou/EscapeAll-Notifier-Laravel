/**
 * sync-availability-webhook.js
 *
 * Orchestrator for GitHub Actions: fetches room IDs from the Laravel webhook API,
 * takes one part of the rooms (part 2 of 4, say), and for a few rooms at a time
 * reads every month and POSTs them to the sync-availability webhook endpoint.
 *
 * The webhook replaces everything stored for a room, so a room is only sent when
 * all its months were read. When EscapeAll refuses a request the run stops there.
 *
 * Usage:
 *   node sync-availability-webhook.js \
 *     webhookUrl=https://yourdomain.com/api/webhook/sync-availability \
 *     roomIdsUrl=https://yourdomain.com/api/webhook/room-ids \
 *     webhookSecret=your-secret \
 *     months=10 \
 *     part=1 parts=4 \
 *     batchSize=10 \
 *     delayMs=30000 \
 *     maxMinutes=320
 */

const { execFileSync } = require('child_process');
const path = require('path');

// ── Parse args ──
const args = Object.fromEntries(
    process.argv.slice(2).map(a => {
        const [k, ...v] = a.split('=');
        return [k, v.join('=')];
    })
);

const WEBHOOK_URL    = args.webhookUrl    || '';
const ROOM_IDS_URL   = args.roomIdsUrl   || '';
const WEBHOOK_SECRET = args.webhookSecret || '';
const MONTHS         = parseInt(args.months    || '10', 10);
const BATCH_SIZE     = parseInt(args.batchSize || '10', 10);
const DELAY_MS       = parseInt(args.delayMs   || '30000', 10);
const PART           = parseInt(args.part      || '1', 10);
const PARTS          = parseInt(args.parts     || '1', 10);
const MAX_MINUTES    = parseInt(args.maxMinutes || '320', 10);
const DATE_BATCH_MONTHS = 2;
const REFUSED = 3; // exit code of fetch-availability-fast.js

if (!WEBHOOK_URL || !ROOM_IDS_URL || !WEBHOOK_SECRET) {
    console.error('[sync-avail] Missing required args: webhookUrl, roomIdsUrl, webhookSecret');
    process.exit(1);
}

if (!(PART >= 1 && PART <= PARTS)) {
    console.error(`[sync-avail] part must be between 1 and ${PARTS}`);
    process.exit(1);
}

/** Every PARTS-th room. Starts at another room each day, so a run that is cut short does not always miss the same ones. */
function roomsOfPart(ids, day = Math.floor(Date.now() / 86400000)) {
    const mine = [...ids].sort().filter((_, i) => i % PARTS === PART - 1);
    const start = mine.length ? (day * 37) % mine.length : 0;
    return [...mine.slice(start), ...mine.slice(0, start)];
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function post(results, tries = 3) {
    const body = JSON.stringify({ results, from: new Date().toISOString().split('T')[0] });
    for (let attempt = 1; attempt <= tries; attempt++) {
        try {
            const res = await fetch(WEBHOOK_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                    'X-Webhook-Secret': WEBHOOK_SECRET,
                },
                body,
            });
            const answer = (await res.text()).substring(0, 200);
            console.error(`  ${res.ok ? '✓' : '✗'} Sent ${Object.keys(results).length} rooms: ${res.status} ${answer}`);
            if (res.ok) return true;
        } catch (err) {
            console.error(`  ✗ Sending failed: ${err.message}`);
        }
        if (attempt < tries) await sleep(attempt * 3000);
    }
    return false;
}

(async () => {
    try {
        // ── 1) Fetch room IDs from Laravel ──
        console.error('[sync-avail] Fetching room IDs...');
        const idsRes = await fetch(ROOM_IDS_URL, {
            headers: {
                'Accept': 'application/json',
                'X-Webhook-Secret': WEBHOOK_SECRET,
            },
        });

        if (!idsRes.ok) {
            console.error(`[sync-avail] Failed to fetch room IDs: ${idsRes.status}`);
            process.exit(1);
        }

        const idsData = await idsRes.json();
        const allExtIds = roomsOfPart(idsData.room_ids || []);
        console.error(`[sync-avail] Part ${PART} of ${PARTS}: ${allExtIds.length} of ${(idsData.room_ids || []).length} rooms`);

        if (allExtIds.length === 0) {
            console.error('[sync-avail] No rooms to process');
            process.exit(0);
        }

        // ── 2) Build date passes (2-month batches) ──
        const datePasses = [];
        const now = new Date();
        now.setHours(0, 0, 0, 0);
        const end = new Date(now);
        end.setMonth(end.getMonth() + MONTHS);

        const cursor = new Date(now);
        while (cursor < end) {
            const passFrom = cursor.toISOString().split('T')[0];
            const passEnd = new Date(cursor);
            passEnd.setMonth(passEnd.getMonth() + DATE_BATCH_MONTHS);
            const passUntil = passEnd < end ? passEnd.toISOString().split('T')[0] : end.toISOString().split('T')[0];
            datePasses.push({ from: passFrom, until: passUntil });
            cursor.setMonth(cursor.getMonth() + DATE_BATCH_MONTHS);
        }

        console.error(`[sync-avail] ${datePasses.length} date passes, ${BATCH_SIZE} rooms/batch, delay=${DELAY_MS}ms`);

        // ── 3) Read a few rooms completely, send them, then take the next few ──
        const fetchScript = path.join(__dirname, 'fetch-availability-fast.js');
        const deadline = Date.now() + MAX_MINUTES * 60000;
        const timeout = BATCH_SIZE * (DELAY_MS + 30000) + 120000;
        let sent = 0;
        let refused = false;
        let failed = false;

        for (let i = 0; i < allExtIds.length && !refused; i += BATCH_SIZE) {
            if (Date.now() > deadline) {
                console.error(`[sync-avail] Out of time after ${i} of ${allExtIds.length} rooms.`);
                failed = true;
                break;
            }
            const batch = allExtIds.slice(i, i + BATCH_SIZE);
            console.error(`\n═══ Rooms ${i + 1}-${i + batch.length} of ${allExtIds.length} ═══`);
            let rooms = Object.fromEntries(batch.map(id => [id, []]));

            for (const [n, pass] of datePasses.entries()) {
                if (i + n > 0) await sleep(DELAY_MS);
                const ids = Object.keys(rooms);
                if (ids.length === 0) break;
                try {
                    const results = JSON.parse(execFileSync('node', [
                        fetchScript,
                        `from=${pass.from}`,
                        `until=${pass.until}`,
                        `serviceIds=${ids.join(',')}`,
                        'language=el',
                        'bookedBy=1',
                        'noGifts=false',
                        `delayMs=${DELAY_MS}`,
                        'strict=1',
                    ], {
                        cwd: path.dirname(fetchScript),
                        env: {
                            ...process.env,
                            NODE_PATH: path.join(__dirname, '..', 'automation', 'node_modules'),
                        },
                        stdio: ['ignore', 'pipe', 'inherit'],
                        timeout,
                        maxBuffer: 100 * 1024 * 1024, // 100 MB
                    }).toString());

                    // A room that failed for any month is left as it is until its next turn.
                    rooms = Object.fromEntries(ids.filter(id => Array.isArray(results[id])).map(id => [id, [...rooms[id], ...results[id]]]));
                } catch (err) {
                    refused = err.status === REFUSED;
                    failed = true;
                    if (!refused) console.error(`  ✗ Rooms skipped: ${err.message}`);
                    rooms = {};
                    break;
                }
            }

            const complete = Object.fromEntries(Object.entries(rooms).filter(([, days]) => days.length > 0));
            const count = Object.keys(complete).length;
            if (count === 0) continue;
            if (await post(complete)) {
                sent += count;
            } else {
                failed = true;
            }
        }

        console.error(`\n[sync-avail] Updated ${sent} of ${allExtIds.length} rooms.`);
        if (refused) {
            console.error('::error::EscapeAll refused the requests (403 or 429), so the run stopped. Rooms not reached keep their old availability.');
        }
        if (failed) process.exitCode = 1;
    } catch (err) {
        console.error(`[sync-avail] Fatal error: ${err.message}`);
        process.exitCode = 1;
    }
})();
