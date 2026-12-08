'use strict';

const http = require('http');
const { isServerless } = require('./src/config/env');
const { initialiseDatabase, isDbMongo } = require('./src/config/database');
const { createApp } = require('./src/app');
const { sendEmail, getEmailHeaderHtml, getEmailFooterHtml, wrapEmailHtml } = require('./src/services/emailService');
const { sendSMS } = require('./src/services/smsService');
const { generateQrWithLogo, generateODPdfInternal } = require('./src/services/odService');

const app = createApp();

async function startServer() {
    const port = parseInt(process.env.PORT || '3000', 10);
    await initialiseDatabase();

    if (!isServerless() && !app.get('server_started')) {
        const server = http.createServer(app);
        server.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                console.log(`[Server Notice]: Port ${port} is already in use.`);
            } else {
                console.error('[Server Error]:', err.message);
            }
        });
        server.listen(port, '0.0.0.0', () => {
            const mongoConnected = isDbMongo();
            const engine = mongoConnected ? 'MongoDB' : 'SQLite';
            if (mongoConnected) {
                console.log('MongoDB connected');
            } else {
                console.log('MongoDB not connected (using SQLite fallback)');
            }
            console.log(`XPLOITX 2027 server listening on http://localhost:${port}/ (${engine})`);
        });
        app.set('server_started', true);
        return server;
    }
    return null;
}

if (require.main === module && !isServerless()) {
    process.on('unhandledRejection', (reason) => {
        console.error('[Unhandled Rejection]:', reason && reason.message ? reason.message : reason);
    });
    startServer().catch((err) => {
        console.error('[Startup Fatal]:', err.message);
        process.exit(1);
    });
}

app.startServer = startServer;
app.sendEmail = sendEmail;
app.getEmailHeaderHtml = getEmailHeaderHtml;
app.getEmailFooterHtml = getEmailFooterHtml;
app.wrapEmailHtml = wrapEmailHtml;
app.generateQrWithLogo = generateQrWithLogo;
app.generateODPdfInternal = generateODPdfInternal;
app.sendSMS = sendSMS;

module.exports = app;
