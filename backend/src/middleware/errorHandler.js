'use strict';

function notFoundApiHandler(req, res) {
    return res.status(404).json({ error: 'API endpoint not found.' });
}

function globalErrorHandler(err, req, res, _next) {
    if (res.headersSent) return;

    if (err && err.name === 'MulterError') {
        const msg = err.code === 'LIMIT_FILE_SIZE'
            ? 'Uploaded file exceeds the 5MB maximum limit.'
            : 'Invalid file upload request.';
        return res.status(400).json({ error: msg });
    }

    if (err && err.message && err.message.startsWith('CORS Policy Blocked')) {
        return res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
    }

    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Malformed JSON request payload.' });
    }

    const status = err && err.statusCode && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;

    console.error(`[API Error ${status}] ${req.method} ${req.originalUrl}:`, err && err.message ? err.message : err);

    const safeMessage = status < 500 && err && err.message
        ? err.message
        : 'An unexpected internal error occurred. Please try again later.';

    return res.status(status).json({ error: safeMessage });
}

module.exports = {
    notFoundApiHandler,
    globalErrorHandler
};
