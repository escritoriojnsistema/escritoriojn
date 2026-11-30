import {imports37Router} from './modules/imports37/router.js';
import {categoryIntakeRouter} from './modules/category-intake/router.js';
import {portalIntakeRouter} from './modules/portal-intake/router.js';
import {portalDocumentsRouter} from './modules/portal-documents/router.js';
import {portalIdentityRouter} from './modules/portal-identity/router.js';
import {specializedRouter} from './modules/specialized/router.js';
import {ruralRouter} from './modules/rural/router.js';
import {requestLevelsRouter} from './modules/request-levels/router.js';
import {privacyRouter} from './modules/privacy/router.js';
import {retentionRouter} from './modules/retention/router.js';
import {portalRequestsRouter} from './modules/portal-requests/router.js';
import {accountClosureRouter} from './modules/account-closure/router.js';
import {categoriesRouter} from './modules/categories/router.js';
import {accessSettingsRouter} from './modules/access-settings/router.js';
import {requestArchivesRouter} from './modules/request-archives/router.js';
import {workflowRouter} from './modules/document-workflow/router.js';
import {commercialRouter} from './modules/document-commercial/router.js';
import {financeRouter} from './modules/finance/router.js';
import {templatesRouter} from './modules/templates/router.js';
import {documentsRouter} from './modules/documents/router.js';
import {smartDocumentsRouter} from './modules/smart-documents/router.js';
import express, { type ErrorRequestHandler } from 'express';
import { MAX_VALIDATION_MESSAGE_LENGTH, type HealthResponse, type ValidationResponse } from '../shared/api.js';
import { errorResponse } from './errors.js';
import { authRouter } from './modules/auth/router.js';
import { accountRouter } from './modules/account/router.js';
import { governanceRouter } from './modules/governance/router.js';
import { teamRouter } from './modules/team/router.js';
import { customersRouter } from './modules/customers/router.js';
import { customerRelationsRouter } from './modules/customer-relations/router.js';
import { servicesRouter } from './modules/services/router.js';
import {requestTelemetry36} from './telemetry36.js';
import {operations36Router} from './modules/operations36/router.js';
import { requestsRouter } from './modules/requests/router.js';
import { attachmentsRouter } from './modules/attachments/router.js';
import { notificationsRouter } from './modules/notifications/router.js';
import { cashRouter } from './modules/cash/router.js';
import { chargesRouter } from './modules/charges/router.js';
import { checklistsRouter } from './modules/checklists/router.js';
import { requestDeletionRouter } from './modules/request-deletion/router.js';
import { paymentCheckoutRouter } from './modules/payment-checkout/router.js';
import { financialApprovalsRouter } from './modules/financial-approvals/router.js';
import { paymentProvidersRouter } from './modules/payment-providers/router.js';
import { securityBackupRouter } from './modules/security-backup/router.js';
import { apiRateLimitShield, securityHeadersShield } from './security/shield.js';

export const app = express();
app.disable('x-powered-by');
app.use(securityHeadersShield);
app.use((req, res, next) => {
  const publicPwa = /^\/(offline\.html|icons\/(app-192|app-512|apple-touch-icon)\.png)$/.test(req.path);
  if (req.method === 'GET' && req.accepts('html') && !publicPwa && !/^\/(assets|images|src|node_modules|@)/.test(req.path)) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  next();
});
const api = express.Router();
api.use(requestTelemetry36);
api.use(apiRateLimitShield());
api.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
api.get('/health', (_req, res) => {
  res.json({ data: { status: 'ok', service: 'escritorio-jn-api' } } satisfies HealthResponse);
});
api.use('/categories',categoriesRouter);
api.use('/operations',operations36Router);
api.use('/imports',imports37Router);
api.use('/security-backup',securityBackupRouter);
api.use('/access-settings',accessSettingsRouter);
api.use('/request-archives',requestArchivesRouter);
api.use('/auth',authRouter);
api.use('/portal-identity',portalIdentityRouter);
api.use('/portal-documents',portalDocumentsRouter);
api.use('/portal-intake',portalIntakeRouter);
api.use('/category-intake',categoryIntakeRouter);
api.use('/account',accountRouter);
api.use('/account-closure',accountClosureRouter);
api.use('/privacy',privacyRouter);
api.use('/retention',retentionRouter);
api.use('/request-levels',requestLevelsRouter);
api.use('/portal-requests',portalRequestsRouter);
api.use('/team',teamRouter);
api.use('/governance',governanceRouter);
api.use('/customers',customersRouter);
api.use('/rural',ruralRouter);
api.use('/specialized',specializedRouter);
api.use('/customer-relations',customerRelationsRouter);
api.use('/services',servicesRouter);
api.use('/requests',requestsRouter);
api.use('/request-deletion',requestDeletionRouter);
api.use('/attachments',attachmentsRouter);
api.use('/checklists',checklistsRouter);
api.use('/charges',chargesRouter);
api.use('/cash',cashRouter);
api.use('/payment-checkout',paymentCheckoutRouter);
api.use('/financial-approvals',financialApprovalsRouter);
api.use('/payment-providers',paymentProvidersRouter);
api.use('/finance',financeRouter);
api.use('/templates',templatesRouter);
api.use('/document-commercial',commercialRouter);
api.use('/document-workflow',workflowRouter);
api.use('/documents',documentsRouter);
api.use('/smart-documents',smartDocumentsRouter);
api.use('/notifications',notificationsRouter);
api.post('/validate', (req, res, next) => {
  if (!req.is('application/json')) {
    errorResponse(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Envie um corpo JSON.');
    return;
  }
  next();
}, express.json({ limit: '1kb' }), (req, res) => {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !('message' in body)
    || Object.keys(body).length !== 1 || typeof body.message !== 'string'
    || body.message.trim().length === 0 || body.message.length > MAX_VALIDATION_MESSAGE_LENGTH) {
    errorResponse(res, 422, 'VALIDATION_ERROR', 'Informe uma mensagem de 1 a 120 caracteres.');
    return;
  }
  res.json({ data: { valid: true } } satisfies ValidationResponse);
});
api.use((_req, res) => {
  errorResponse(res, 404, 'NOT_FOUND', 'Rota da API não encontrada.');
});
const apiErrorHandler: ErrorRequestHandler = (error: { type?: string }, _req, res, _next) => {
  if (error.type === 'entity.parse.failed') errorResponse(res, 400, 'INVALID_JSON', 'JSON inválido.');
  else if (error.type === 'entity.too.large') errorResponse(res, 413, 'PAYLOAD_TOO_LARGE', 'Corpo da requisição excede o limite.');
  else errorResponse(res, 500, 'INTERNAL_ERROR', 'Não foi possível concluir a operação.');
};
api.use(apiErrorHandler);
app.use('/api', api);
