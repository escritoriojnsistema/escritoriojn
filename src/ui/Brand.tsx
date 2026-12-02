import { Link } from 'react-router-dom';
import { paths } from '../app/routes';
import { useAccountHome } from '../features/auth/useAccountHome';
import { BrandEmblem } from './BrandEmblem';

export function Brand({
  light = false,
  emblem = 'caduceus',
  to,
  decorative = false,
}: {
  light?: boolean;
  emblem?: 'monogram' | 'scale' | 'caduceus';
  to?: string;
  decorative?: boolean;
}) {
  const accountHome = useAccountHome();
  const useEmblem = emblem !== 'monogram';
  const className = `brand ${light ? 'brand-light' : ''} ${useEmblem ? 'brand-emblem-scale brand-emblem-caduceus' : ''}`.trim();
  const content = (
    <>
      {useEmblem ? (
        <span className="brand-scale-icon brand-emblem-icon" aria-hidden="true">
          <BrandEmblem size={34} />
        </span>
      ) : (
        <span className="brand-monogram" aria-hidden="true">
          JN
        </span>
      )}
      <span className="brand-label">
        <strong>ESCRITÓRIO JN</strong>
        <small>SOLUÇÕES EM GESTÃO E DOCUMENTAÇÃO</small>
      </span>
    </>
  );

  if (decorative) {
    return (
      <div className={className} aria-hidden="true">
        {content}
      </div>
    );
  }

  return (
    <Link
      to={to ?? accountHome ?? paths.home}
      className={className}
      aria-label="Escritório JN — início"
    >
      {content}
    </Link>
  );
}
