import { useState } from 'react';
import {
  Building2,
  ChevronRight,
  Cookie,
  FileText,
  ShieldCheck,
} from 'lucide-react';
import { CopyrightPage } from '../privacy/CopyrightPage';
import { InfoTrigger } from '../privacy/InfoTrigger';
import { PrivacySettings } from './PrivacySettings';

export function LegalSettings({
  office,
  canEditCopyright,
  canEditController,
  busy,
  onPendingChange,
}: {
  office: string;
  canEditCopyright: boolean;
  canEditController: boolean;
  busy: boolean;
  onPendingChange: (pending: boolean) => void;
}) {
  const [copyright, setCopyright] = useState(false);
  return (
    <>
      <div
        className="settings-destinations legal-destinations"
        aria-label="Leis e privacidade"
      >
        <InfoTrigger section="privacy" disabled={busy}>
          <ShieldCheck
            className="settings-module-icon"
            size={20}
            aria-hidden="true"
          />
          <span className="settings-module-copy">
            <strong>Privacidade</strong>
            <small>Aviso de privacidade e tratamento de dados pessoais.</small>
          </span>
          <ChevronRight
            className="settings-chevron"
            size={18}
            aria-hidden="true"
          />
        </InfoTrigger>
        <InfoTrigger section="terms" disabled={busy}>
          <FileText
            className="settings-module-icon"
            size={20}
            aria-hidden="true"
          />
          <span className="settings-module-copy">
            <strong>Termos de uso</strong>
            <small>Regras gerais e responsabilidades do ambiente.</small>
          </span>
          <ChevronRight
            className="settings-chevron"
            size={18}
            aria-hidden="true"
          />
        </InfoTrigger>
        <InfoTrigger section="cookies" disabled={busy}>
          <Cookie
            className="settings-module-icon"
            size={20}
            aria-hidden="true"
          />
          <span className="settings-module-copy">
            <strong>Cookies e preferências</strong>
            <small>Armazenamento essencial de sessão e preferências locais.</small>
          </span>
          <ChevronRight
            className="settings-chevron"
            size={18}
            aria-hidden="true"
          />
        </InfoTrigger>
        <button
          type="button"
          aria-expanded={copyright}
          aria-controls="office-copyright"
          disabled={busy}
          onClick={() => setCopyright(value => !value)}
        >
          <Building2
            className="settings-module-icon"
            size={20}
            aria-hidden="true"
          />
          <span className="settings-module-copy">
            <strong>Escritório JN</strong>
            <small>Identificação institucional e direitos autorais.</small>
          </span>
          <ChevronRight
            className="settings-chevron"
            size={18}
            aria-hidden="true"
          />
        </button>
      </div>
      <div id="office-copyright">
        {copyright && (
          <CopyrightPage
            office={office}
            editable={canEditCopyright}
            onPendingChange={onPendingChange}
          />
        )}
      </div>
      {canEditController && (
        <details className="privacy-controller-editor">
          <summary>Configurar responsável pelo tratamento</summary>
          <PrivacySettings office={office} onPendingChange={onPendingChange} />
        </details>
      )}
    </>
  );
}
