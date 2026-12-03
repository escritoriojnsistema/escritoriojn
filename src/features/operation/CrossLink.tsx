import { Link, useLocation, type LinkProps } from 'react-router-dom';
import {
  extractReturnStack,
  type NavigationPortal,
} from '../../../shared/navigationReturn';
import {
  buildReturnEntryFromMeta,
  createForwardReturnState,
  readLiveRouterState,
  readReturnStackForKey,
  recordCrossNavigationHop,
  type OriginMeta,
} from './navigationHistory';

export type CrossLinkProps = Omit<LinkProps, 'state'> & {
  origin?: OriginMeta;
  state?: Record<string, unknown>;
  portal?: NavigationPortal;
};

function resolveTargetPathname(to: LinkProps['to']): string {
  if (typeof to === 'string') return to.split('?')[0];
  return to.pathname ?? '/';
}

/**
 * Cross-module Link that automatically records the current screen and active item
 * onto the navigation return stack so Back returns to the exact origin screen/item.
 */
export function CrossLink({
  origin,
  state,
  portal = 'team',
  onClick,
  ...props
}: CrossLinkProps) {
  const location = useLocation();
  const targetPathname = resolveTargetPathname(props.to);

  const rawState = readLiveRouterState(location.state);
  const mirrored = readReturnStackForKey(location.key, portal);
  const effectiveState =
    extractReturnStack(rawState, portal).length > 0
      ? rawState
      : mirrored.length > 0
        ? { ...rawState, return_stack: mirrored }
        : rawState;

  const originMeta: OriginMeta = {
    ...(location.search ? { search: location.search } : {}),
    ...(origin ?? {}),
  };

  const nextState = createForwardReturnState(
    location.pathname,
    effectiveState,
    originMeta,
    state,
    portal,
    targetPathname,
  );

  return (
    <Link
      {...props}
      state={nextState}
      onClick={event => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        const entry = buildReturnEntryFromMeta(location.pathname, originMeta);
        recordCrossNavigationHop(location.key, location.pathname, targetPathname, entry);
      }}
    />
  );
}
