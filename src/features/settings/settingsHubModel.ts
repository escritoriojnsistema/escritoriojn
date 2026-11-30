import type { AccessContext } from '../../../shared/access';
import { paths } from '../../app/routes';
import { settingsNavigation, type OperationItem } from '../operation/navigation';

export type SettingsSection =
  | 'home'
  | 'securityBackup'
  | 'categories'
  | 'access'
  | 'privacy'
  | 'legal'
  | 'payments';

export type SettingsIconKey =
  | 'securityBackup'
  | 'paymentsConfig'
  | 'privacy'
  | 'legal'
  | 'audit'
  | 'archives'
  | 'team'
  | 'categories'
  | 'access'
  | 'account';

export type SettingsHubItem = OperationItem & {
  description: string;
  iconKey: SettingsIconKey;
};

export const SETTINGS_DESCRIPTIONS: Record<SettingsIconKey, string> = {
  securityBackup:
    'Blindagem do sistema, cofre de backup no banco, exportação em pasta com senha e limpeza segura.',
  paymentsConfig:
    'Bancos, Pix, cartões online, maquininhas e diagnósticos de cobrança.',
  privacy: 'Avisos legais e direitos autorais do sistema.',
  legal: 'Consulte os avisos legais e as preferências do navegador.',
  audit: 'Histórico, relatórios e prazo de arquivo.',
  archives: 'Solicitações encerradas e referências preservadas.',
  team: 'Pessoas, funções e permissões de acesso.',
  categories: 'Categorias compartilhadas pelos serviços e solicitações.',
  access: 'Saída automática por inatividade da equipe e dos clientes.',
  account: 'Dados pessoais, segurança e preferências da sua conta.',
};

export const SETTINGS_SECTION_TITLES: Record<SettingsSection, string> = {
  home: 'Configurações',
  securityBackup: 'Segurança e Backup',
  payments: 'Bancos e Pagamentos',
  categories: 'Categorias',
  access: 'Acessos',
  privacy: 'Privacidade',
  legal: 'Leis e privacidade',
};

export const SETTINGS_SECTION_PATHS: Partial<Record<SettingsSection, string>> = {
  securityBackup: paths.settingsSecurityBackup,
  payments: paths.settingsPayments,
  categories: paths.settingsCategories,
  privacy: paths.settingsPrivacy,
  access: paths.settingsAccess,
};

export function resolveEligibleSettingsContexts(
  contexts: AccessContext[],
  section: SettingsSection,
  client: boolean,
): { scoped: AccessContext[]; eligible: AccessContext[] } {
  const scoped = contexts.filter(c =>
    client ? c.role_code === 'client' : c.role_code !== 'client',
  );
  const eligible = scoped.filter(c => {
    if (section === 'home' || section === 'legal') return true;
    if (section === 'securityBackup') {
      return c.role_code === 'owner' && c.permissions.includes('settings.access');
    }
    if (section === 'privacy') {
      return (
        ['owner', 'admin'].includes(c.role_code) &&
        c.permissions.includes('settings.access')
      );
    }
    if (section === 'payments') {
      return (
        ['owner', 'admin'].includes(c.role_code) &&
        c.permissions.includes('settings.access') &&
        c.permissions.includes('payments.providers.manage')
      );
    }
    return (
      c.permissions.includes('settings.access') &&
      ['owner', 'admin'].includes(c.role_code) &&
      c.permissions.includes(
        section === 'categories' ? 'categories.manage' : 'access.manage',
      )
    );
  });
  return { scoped, eligible };
}

export function buildSettingsHubItems(
  context: AccessContext,
  client: boolean,
): SettingsHubItem[] {
  return settingsNavigation(context, client).map(item => {
    const iconKey = item.key as SettingsIconKey;
    return {
      ...item,
      description: SETTINGS_DESCRIPTIONS[iconKey] ?? '',
      iconKey,
    };
  });
}

export function isSettingsSectionAllowed(
  section: SettingsSection,
  items: OperationItem[],
): boolean {
  if (section === 'home' || section === 'legal') return true;
  const requiredPath = SETTINGS_SECTION_PATHS[section];
  if (!requiredPath) return false;
  return items.some(item => item.path === requiredPath);
}

export function settingsSectionDescription(
  section: SettingsSection,
  client: boolean,
): string | undefined {
  if (section === 'home') {
    return client
      ? 'Dados e preferências da sua conta.'
      : 'Organização, pessoas e regras do escritório.';
  }
  if (section === 'securityBackup') {
    return 'Proteção completa do sistema, backup verificado no banco, exportação protegida por senha e limpeza segura.';
  }
  if (section === 'payments') {
    return 'Contas de recebimento, pagamentos manuais e conexões com provedores.';
  }
  if (section === 'privacy' || section === 'legal') {
    return undefined;
  }
  return 'Configuração oficial deste escritório.';
}
