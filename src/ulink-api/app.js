const express = require('express');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');

const config = require('./config');
const logger = require('./utils/logger');
const { notFoundHandler, errorHandler } = require('./middlewares/errorHandler');
const openapiSpec = require('./openapi/spec');

const rootRouter = require('./routes/meta/root');
const healthRouter = require('./routes/meta/health');
const usersRouter = require('./routes/users');
const jobsRouter = require('./routes/jobs');
const pipelineRouter = require('./routes/jobs/pipeline');
const apiPipelineRouter = require('./routes/jobs/apiPipeline');
const apiReviewPipelineRouter = require('./routes/jobs/apiReviewPipeline');
const reviewPipelineRouter = require('./routes/jobs/reviewPipeline');
const casesRouter = require('./routes/cases');
const stpSettingsRouter = require('./routes/stpSettings');
const llmCallsRouter = require('./routes/llmCalls');
const aiChecklistRouter = require('./routes/aiChecklist');
const devClaimRecognitionRouter = require('./routes/dev/claimRecognition');
const devDocumentCheckingRouter = require('./routes/dev/documentChecking');
const devCasesRouter = require('./routes/dev/cases');
const devEmailSenderRouter = require('./routes/dev/emailSender');
const devMemberVerificationRouter = require('./routes/dev/memberVerification');
const devIcd10Router = require('./routes/dev/icd10');
const devIasClaimPreparationRouter = require('./routes/dev/iasClaimPreparation');
const devIasClaimCreationRouter = require('./routes/dev/iasClaimCreation');
const devConsoleUploadRouter = require('./routes/dev/consoleUpload');
const devIasClaimStpRouter = require('./routes/dev/iasClaimStp');
const devApiClaimIntakeRouter = require('./routes/dev/apiClaimIntake');

const authRouter = require('./routes/auth');
const { requireAuth, requireRole } = require('./modules/auth/auth');
const { loadCaseScope } = require('./modules/auth/caseScope');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors({ origin: config.corsOrigin }));
app.use(compression());
app.use(
  morgan(config.isProduction ? 'combined' : 'dev', {
    stream: { write: (message) => logger.info(message.trim()) },
  })
);
// Uploading documents from the case page sends the files in the body (base64, up to 20 MB of files) — SYSTEM_4 E4-04.
app.use('/api/cases/:id/documents', express.json({ limit: '30mb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use(
  rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.max,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

app.use('/', rootRouter);
app.use('/health', healthRouter);
app.use('/api/auth', authRouter);
// Pipeline and job routes stay open: cron runs them with no user (decided 2026-09-28).
app.use('/api/jobs', jobsRouter);
app.use('/api/jobs/pipeline', pipelineRouter);
app.use('/api/jobs/api-pipeline', apiPipelineRouter);
app.use('/api/jobs/api-review-pipeline', apiReviewPipelineRouter);
app.use('/api/jobs/review-pipeline', reviewPipelineRouter);
// Everything else needs a logged-in console user; admin-only actions check the role too.
app.use('/api/users', requireAuth, requireRole('super_admin'), usersRouter);
app.use('/api/cases', requireAuth, loadCaseScope, casesRouter);
app.use('/api/stp-settings', requireAuth, stpSettingsRouter);
// AI performance per prompt version (SYSTEM_4 D2) — supervisors.
app.use('/api/llm-calls', requireAuth, requireRole('super_admin'), llmCallsRouter);
// Every member and document check, in plain words (SYSTEM_5 A) — super admin.
app.use('/api/ai-checklist', requireAuth, requireRole('super_admin'), aiChecklistRouter);
app.use('/api/dev', requireAuth, requireRole('super_admin'));
app.use('/api/dev/claim-recognition', devClaimRecognitionRouter);
app.use('/api/dev/document-checking', devDocumentCheckingRouter);
app.use('/api/dev/cases', devCasesRouter);
app.use('/api/dev/email-sender', devEmailSenderRouter);
app.use('/api/dev/member-verification', devMemberVerificationRouter);
app.use('/api/dev/icd10', devIcd10Router);
app.use('/api/dev/ias-claim-preparation', devIasClaimPreparationRouter);
app.use('/api/dev/ias-claim-creation', devIasClaimCreationRouter);
app.use('/api/dev/console-upload', devConsoleUploadRouter);
app.use('/api/dev/ias-claim-stp', devIasClaimStpRouter);
app.use('/api/dev/api-claim-intake', devApiClaimIntakeRouter);

// Swagger UI needs inline script/style, which the global helmet CSP blocks —
// relax it for this path only, everything else keeps the strict default.
app.use(
  '/api/docs',
  (req, res, next) => {
    res.removeHeader('Content-Security-Policy');
    next();
  },
  swaggerUi.serve,
  swaggerUi.setup(openapiSpec)
);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
