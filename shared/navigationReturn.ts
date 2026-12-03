import { uuidPattern, type AccessContext } from './access.js';

export type NavigationPortal = 'team' | 'client';

export type NavigationReturnEntry = {
  pathname: string;
  label: string;
  office_id?: string;
  request_id?: string;
  protocol?: string;
  document_id?: string;
  document_entry?: 'text' | 'review';
  customer_id?: string;
  charge_id?: string;
  session_id?: string;
  tab?: string;
  scope?: string;
  status?: string;
  query?: string;
  section?: string;
  search?: string;
  open_manual_payment?: boolean;
};

export type NavigationReturnState = {
  return_stack?: NavigationReturnEntry[];
  return_to?: {
    pathname: string;
    label: string;
    office_id?: string;
    request_id?: string;
    protocol?: string;
    document_id?: string;
    document_entry?: 'text' | 'review';
    customer_id?: string;
    charge_id?: string;
    session_id?: string;
    tab?: string;
    scope?: string;
    status?: string;
    query?: string;
    section?: string;
    search?: string;
    open_manual_payment?: boolean;
    charge?: unknown;
  };
};

export type ResolvedNavigationReturn = {
  target: NavigationReturnEntry;
  remaining_stack: NavigationReturnEntry[];
  location_state: Record<string, unknown>;
};

export const MAX_RETURN_STACK_DEPTH = 8;

const TEAM_ALLOWED_PATHS = new Set<string>([
  '/painel',
  '/solicitacoes',
  '/anexos',
  '/clientes',
  '/imoveis-rurais',
  '/servicos',
  '/pendencias',
  '/documentos',
  '/modelos',
  '/solicitar-documento',
  '/caixa',
  '/cobrancas',
  '/despesas',
  '/relatorios-financeiros',
  '/atendimento-rapido',
  '/notificacoes',
  '/configuracoes',
  '/configuracoes/categorias',
  '/configuracoes/acessos',
  '/configuracoes/privacidade',
  '/configuracoes/leis-e-privacidade',
  '/configuracoes/arquivados',
  '/configuracoes/bancos-pagamentos',
  '/configuracoes/seguranca-backup',
  '/configuracoes/importacao',
  '/configuracoes/continuidade',
  '/equipe',
  '/auditoria',
  '/arquivados',
  '/conta',
]);

const CLIENT_ALLOWED_PATHS = new Set<string>([
  '/area-cliente',
  '/minhas-solicitacoes',
  '/meus-anexos',
  '/meus-documentos',
  '/modelos-disponiveis',
  '/meus-pagamentos',
  '/minhas-notificacoes',
  '/minhas-configuracoes',
  '/minhas-configuracoes/leis-e-privacidade',
  '/minha-conta',
]);

const DEFAULT_PATH_LABELS: Record<string, string> = {
  '/painel': 'Voltar ao início',
  '/area-cliente': 'Voltar ao início',
  '/solicitacoes': 'Voltar às solicitações',
  '/minhas-solicitacoes': 'Voltar às solicitações',
  '/anexos': 'Voltar aos anexos',
  '/meus-anexos': 'Voltar aos anexos',
  '/clientes': 'Voltar aos clientes',
  '/imoveis-rurais': 'Voltar aos imóveis rurais',
  '/servicos': 'Voltar aos serviços',
  '/pendencias': 'Voltar ao checklist',
  '/documentos': 'Voltar aos documentos',
  '/meus-documentos': 'Voltar aos documentos',
  '/modelos': 'Voltar aos modelos',
  '/solicitar-documento': 'Voltar ao catálogo de documentos',
  '/modelos-disponiveis': 'Voltar aos documentos disponíveis',
  '/caixa': 'Voltar ao caixa',
  '/cobrancas': 'Voltar às cobranças',
  '/despesas': 'Voltar às despesas',
  '/relatorios-financeiros': 'Voltar aos relatórios financeiros',
  '/atendimento-rapido': 'Voltar ao atendimento rápido',
  '/meus-pagamentos': 'Voltar aos pagamentos',
  '/notificacoes': 'Voltar às notificações',
  '/minhas-notificacoes': 'Voltar às notificações',
  '/configuracoes': 'Voltar às configurações',
  '/configuracoes/categorias': 'Voltar às categorias',
  '/configuracoes/acessos': 'Voltar aos acessos',
  '/configuracoes/privacidade': 'Voltar à privacidade',
  '/configuracoes/leis-e-privacidade': 'Voltar a leis e privacidade',
  '/configuracoes/arquivados': 'Voltar aos arquivados',
  '/configuracoes/bancos-pagamentos': 'Voltar a bancos e pagamentos',
  '/configuracoes/seguranca-backup': 'Voltar à segurança e backup',
  '/configuracoes/importacao': 'Voltar à importação',
  '/minhas-configuracoes': 'Voltar às configurações',
  '/minhas-configuracoes/leis-e-privacidade': 'Voltar a leis e privacidade',
  '/equipe': 'Voltar à equipe',
  '/auditoria': 'Voltar à auditoria',
  '/arquivados': 'Voltar aos arquivados',
  '/conta': 'Voltar à conta',
  '/minha-conta': 'Voltar à conta',
};

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const PROTOCOL_PATTERN = /^[A-Za-z0-9._-]{2,32}$/;
const TOKEN_PATTERN = /^[a-z0-9_-]{1,40}$/i;
const SAFE_SEARCH_PATTERN = /^\?[a-z0-9_=&%.-]{1,120}$/i;

export function normalizeInternalPath(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed) return '/';
  const clean = trimmed.replace(/\/+$/, '').toLowerCase();
  return clean || '/';
}

export function isSafeInternalPath(pathname: unknown, portal?: NavigationPortal): pathname is string {
  if (typeof pathname !== 'string') return false;
  if (pathname.length === 0 || pathname.length > 120) return false;
  if (CONTROL_CHAR_PATTERN.test(pathname)) return false;
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return false;
  if (pathname.includes('\\') || pathname.includes('..') || pathname.includes('?') || pathname.includes('#')) {
    return false;
  }
  const normalized = normalizeInternalPath(pathname);
  if (portal === 'team') return TEAM_ALLOWED_PATHS.has(normalized);
  if (portal === 'client') return CLIENT_ALLOWED_PATHS.has(normalized);
  return TEAM_ALLOWED_PATHS.has(normalized) || CLIENT_ALLOWED_PATHS.has(normalized);
}

export function defaultReturnLabelForPath(
  pathname: string,
  meta?: { protocol?: string; request_id?: string; document_id?: string },
): string {
  const normalized = normalizeInternalPath(pathname);
  if (
    (normalized === '/solicitacoes' || normalized === '/minhas-solicitacoes') &&
    meta?.protocol &&
    PROTOCOL_PATTERN.test(meta.protocol.trim())
  ) {
    return `Voltar para solicitação ${meta.protocol.trim()}`;
  }
  if ((normalized === '/solicitacoes' || normalized === '/minhas-solicitacoes') && meta?.request_id) {
    return 'Voltar para a solicitação';
  }
  if ((normalized === '/cobrancas' || normalized === '/meus-pagamentos') && meta?.protocol) {
    return `Voltar à cobrança ${meta.protocol.trim()}`;
  }
  if ((normalized === '/documentos' || normalized === '/meus-documentos') && meta?.document_id) {
    return 'Voltar ao documento';
  }
  return DEFAULT_PATH_LABELS[normalized] ?? 'Voltar à tela anterior';
}

function cleanLabel(raw: unknown, fallbackPath: string, meta?: { protocol?: string; request_id?: string; document_id?: string }): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned.length >= 2 && cleaned.length <= 90) {
      return cleaned;
    }
  }
  return defaultReturnLabelForPath(fallbackPath, meta);
}

function cleanUuid(raw: unknown): string | undefined {
  return typeof raw === 'string' && uuidPattern.test(raw) ? raw : undefined;
}

function cleanProtocol(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return PROTOCOL_PATTERN.test(trimmed) ? trimmed : undefined;
}

function cleanToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return TOKEN_PATTERN.test(trimmed) ? trimmed : undefined;
}

function cleanQuery(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120 || CONTROL_CHAR_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function cleanSearch(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return SAFE_SEARCH_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function sanitizeReturnEntry(
  raw: unknown,
  portal: NavigationPortal,
): NavigationReturnEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!isSafeInternalPath(record.pathname, portal)) return null;
  const pathname = normalizeInternalPath(record.pathname);
  const office_id = cleanUuid(record.office_id);
  const request_id = cleanUuid(record.request_id);
  const protocol = cleanProtocol(record.protocol);
  const document_id = cleanUuid(record.document_id);
  const document_entry =
    record.document_entry === 'review' || record.document_entry === 'text'
      ? record.document_entry
      : undefined;
  const customer_id = cleanUuid(record.customer_id);
  const charge_id = cleanUuid(record.charge_id);
  const session_id = cleanUuid(record.session_id);
  const tab = cleanToken(record.tab);
  const scope = cleanToken(record.scope);
  const status = cleanToken(record.status);
  const query = cleanQuery(record.query);
  const section = cleanToken(record.section);
  const search = cleanSearch(record.search);
  const open_manual_payment = record.open_manual_payment === true ? true : undefined;
  const label = cleanLabel(record.label, pathname, { protocol, request_id, document_id });

  const entry: NavigationReturnEntry = { pathname, label };
  if (office_id) entry.office_id = office_id;
  if (request_id) entry.request_id = request_id;
  if (protocol) entry.protocol = protocol;
  if (document_id) entry.document_id = document_id;
  if (document_entry) entry.document_entry = document_entry;
  if (customer_id) entry.customer_id = customer_id;
  if (charge_id) entry.charge_id = charge_id;
  if (session_id) entry.session_id = session_id;
  if (tab) entry.tab = tab;
  if (scope) entry.scope = scope;
  if (status) entry.status = status;
  if (query) entry.query = query;
  if (section) entry.section = section;
  if (search) entry.search = search;
  if (open_manual_payment) entry.open_manual_payment = true;
  return entry;
}

function entrySignature(entry: NavigationReturnEntry): string {
  return [
    entry.pathname,
    entry.office_id ?? '',
    entry.request_id ?? '',
    entry.document_id ?? '',
    entry.customer_id ?? '',
    entry.session_id ?? '',
    entry.tab ?? '',
    entry.section ?? '',
  ].join('|');
}

export function extractReturnStack(
  state: unknown,
  portal: NavigationPortal,
): NavigationReturnEntry[] {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return [];
  const record = state as Record<string, unknown>;
  const out: NavigationReturnEntry[] = [];

  if (Array.isArray(record.return_stack)) {
    for (const item of record.return_stack.slice(-MAX_RETURN_STACK_DEPTH)) {
      const sanitized = sanitizeReturnEntry(item, portal);
      if (sanitized) out.push(sanitized);
    }
  }

  if (out.length === 0 && record.return_to) {
    const legacy = sanitizeReturnEntry(record.return_to, portal);
    if (legacy) out.push(legacy);
  }

  return out;
}

export function pushReturnEntry(
  existingStack: NavigationReturnEntry[],
  nextEntry: NavigationReturnEntry | null,
  portal: NavigationPortal,
): NavigationReturnEntry[] {
  const cleanStack = existingStack
    .map((item) => sanitizeReturnEntry(item, portal))
    .filter((item): item is NavigationReturnEntry => item !== null);
  const sanitizedNext = nextEntry ? sanitizeReturnEntry(nextEntry, portal) : null;
  if (!sanitizedNext) return cleanStack.slice(-MAX_RETURN_STACK_DEPTH);

  const nextSig = entrySignature(sanitizedNext);
  const existingIndex = cleanStack.findIndex((item) => entrySignature(item) === nextSig);
  if (existingIndex >= 0) {
    return [...cleanStack.slice(0, existingIndex), sanitizedNext].slice(-MAX_RETURN_STACK_DEPTH);
  }
  return [...cleanStack, sanitizedNext].slice(-MAX_RETURN_STACK_DEPTH);
}

export function canAccessReturnEntry(
  entry: NavigationReturnEntry,
  portal: NavigationPortal,
  contexts: AccessContext[],
): boolean {
  if (!isSafeInternalPath(entry.pathname, portal)) return false;
  const scoped = contexts.filter((ctx) =>
    portal === 'client' ? ctx.role_code === 'client' : ctx.role_code !== 'client',
  );
  if (scoped.length === 0) return false;

  const matching = entry.office_id
    ? scoped.filter((ctx) => ctx.office_id === entry.office_id)
    : scoped;
  if (matching.length === 0) return false;

  if (portal === 'client') return true;

  const hasAll = (perms: string[]) =>
    matching.some((ctx) => perms.every((perm) => ctx.permissions.includes(perm)));
  const isAdminOrOwner = matching.some((ctx) => ctx.role_code === 'owner' || ctx.role_code === 'admin');
  const isOwner = matching.some((ctx) => ctx.role_code === 'owner');

  switch (entry.pathname) {
    case '/painel':
    case '/notificacoes':
    case '/configuracoes':
    case '/configuracoes/leis-e-privacidade':
    case '/conta':
      return true;
    case '/solicitacoes':
      return hasAll(['requests.read']);
    case '/anexos':
      return hasAll(['requests.read', 'files.read']);
    case '/clientes':
      return hasAll(['customers.read']);
    case '/imoveis-rurais':
      return hasAll(['customers.read', 'rural.read']);
    case '/servicos':
      return hasAll(['services.read']);
    case '/pendencias':
      return hasAll(['requests.read', 'checklists.read']);
    case '/documentos':
    case '/solicitar-documento':
      return hasAll(['documents.read', 'requests.read', 'customers.read']) || hasAll(['templates.read']);
    case '/modelos':
      return hasAll(['templates.read']);
    case '/caixa':
    case '/atendimento-rapido':
      return hasAll(['cash.read']) || hasAll(['requests.read', 'charges.read']);
    case '/cobrancas':
      return hasAll(['requests.read', 'charges.read']);
    case '/despesas':
      return hasAll(['cash.read']) || hasAll(['expenses.read']);
    case '/relatorios-financeiros':
      return hasAll(['cash.read']) || hasAll(['finance.reports.read']);
    case '/equipe':
      return hasAll(['users.manage']);
    case '/auditoria':
      return hasAll(['audit.read']);
    case '/arquivados':
    case '/configuracoes/arquivados':
      return hasAll(['archives.manage']) || (isOwner && hasAll(['settings.access'])) || (isAdminOrOwner && (hasAll(['requests.read', 'requests.archives.manage']) || hasAll(['users.manage'])));
    case '/configuracoes/categorias':
      return isAdminOrOwner && hasAll(['settings.access', 'categories.manage']);
    case '/configuracoes/acessos':
      return isAdminOrOwner && hasAll(['settings.access', 'access.manage']);
    case '/configuracoes/privacidade':
      return isAdminOrOwner && hasAll(['settings.access']);
    case '/configuracoes/bancos-pagamentos':
      return isAdminOrOwner && hasAll(['settings.access', 'payments.providers.manage']);
    case '/configuracoes/seguranca-backup':
    case '/configuracoes/importacao':
    case '/configuracoes/continuidade':
      return isOwner && hasAll(['settings.access']);
    default:
      return false;
  }
}

export function buildReturnLocationState(
  target: NavigationReturnEntry,
  remainingStack: NavigationReturnEntry[],
): Record<string, unknown> {
  const nextState: Record<string, unknown> = {
    restored_from_return: true,
  };
  if (target.office_id) nextState.office_id = target.office_id;
  if (target.request_id) nextState.request_id = target.request_id;
  if (target.protocol) nextState.protocol = target.protocol;
  if (target.document_id) nextState.document_id = target.document_id;
  if (target.document_entry) nextState.document_entry = target.document_entry;
  if (target.customer_id) nextState.customer_id = target.customer_id;
  if (target.charge_id) nextState.charge_id = target.charge_id;
  if (target.session_id) nextState.session_id = target.session_id;
  if (target.tab) nextState.tab = target.tab;
  if (target.scope) nextState.scope = target.scope;
  if (target.status) nextState.status = target.status;
  if (target.query) nextState.query = target.query;
  if (target.section) nextState.section = target.section;
  if (target.open_manual_payment) nextState.open_manual_payment = true;
  if (remainingStack.length > 0) {
    nextState.return_stack = remainingStack;
    nextState.return_to = remainingStack[remainingStack.length - 1];
  }
  return nextState;
}

export function buildForwardReturnState(
  currentEntry: NavigationReturnEntry,
  targetState: Record<string, unknown> | undefined,
  currentLocationState: unknown,
  portal: NavigationPortal,
  targetPathname?: string,
): Record<string, unknown> {
  const existingStack = extractReturnStack(currentLocationState, portal);
  const normalizedCurrent = normalizeInternalPath(currentEntry.pathname);
  const normalizedTarget = targetPathname ? normalizeInternalPath(targetPathname) : null;
  const sameModuleRoute =
    normalizedTarget !== null && normalizedTarget === normalizedCurrent;

  const nextStack = sameModuleRoute
    ? existingStack
    : pushReturnEntry(existingStack, currentEntry, portal);
  const top = nextStack[nextStack.length - 1];
  const merged: Record<string, unknown> = { ...(targetState ?? {}) };
  if (nextStack.length > 0) {
    merged.return_stack = nextStack;
    if (!merged.return_to && top) {
      merged.return_to = top;
    }
  }
  return merged;
}

export function resolveReturnFromState(
  state: unknown,
  portal: NavigationPortal,
  contexts: AccessContext[],
  currentPathname?: string,
  currentEntityId?: string,
): ResolvedNavigationReturn | null {
  const stack = extractReturnStack(state, portal);
  if (stack.length === 0) return null;

  const normalizedCurrent = currentPathname ? normalizeInternalPath(currentPathname) : null;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const candidate = stack[index];
    if (!canAccessReturnEntry(candidate, portal, contexts)) continue;
    const sameScreen =
      normalizedCurrent !== null &&
      candidate.pathname === normalizedCurrent &&
      (!currentEntityId ||
        candidate.request_id === currentEntityId ||
        candidate.document_id === currentEntityId);
    if (sameScreen) continue;

    const remaining = stack.slice(0, index);
    return {
      target: candidate,
      remaining_stack: remaining,
      location_state: buildReturnLocationState(candidate, remaining),
    };
  }

  return null;
}

export function sanitizeReturnStackForUser(
  rawStack: unknown,
  portal: NavigationPortal,
  contexts: AccessContext[],
): NavigationReturnEntry[] {
  if (!Array.isArray(rawStack)) return [];
  const clean: NavigationReturnEntry[] = [];
  for (const item of rawStack.slice(-MAX_RETURN_STACK_DEPTH)) {
    const entry = sanitizeReturnEntry(item, portal);
    if (entry && canAccessReturnEntry(entry, portal, contexts)) {
      clean.push(entry);
    }
  }
  return clean;
}
