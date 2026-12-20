const IORedis = require('ioredis');
const { Queue } = require('bullmq');

const mkConn = () => new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
const emailQueue = new Queue('email', {
  connection: mkConn(),
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});

// jobId makes enqueueing idempotent (same booking can never produce two confirmation jobs)
const enqueueBookingConfirmation = (bookingId) =>
  emailQueue.add('booking-confirmation', { bookingId }, { jobId: `booking-confirm-${bookingId}` });

const enqueueEventUpdated = (eventId, changes, version) =>
  emailQueue.add('event-updated', { eventId, changes }, { jobId: `event-updated-${eventId}-${version}` });

module.exports = { emailQueue, mkConn, enqueueBookingConfirmation, enqueueEventUpdated };
