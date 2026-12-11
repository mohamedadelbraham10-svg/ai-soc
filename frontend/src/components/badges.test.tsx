import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AccountStatusBadge,
  AlertPriorityBadge,
  AlertStatusBadge,
  ImportStatusBadge,
  PredictionResultBadge,
  SeverityBadge,
} from './badges';

describe('badges d’état', () => {
  it('affiche toujours un libellé français, jamais la valeur technique', () => {
    render(<>
      <AlertStatusBadge status="investigating" />
      <AlertPriorityBadge priority="critical" />
      <AlertPriorityBadge priority="high" withPrefix />
      <SeverityBadge severity="medium" />
      <ImportStatusBadge status="completed_with_errors" />
      <AccountStatusBadge active={false} />
    </>);

    for (const label of ['En investigation', 'Critique', 'Priorité Élevée', 'Moyenne', 'Terminé avec des erreurs', 'Désactivé']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    for (const code of ['investigating', 'critical', 'high', 'medium', 'completed_with_errors']) {
      expect(screen.queryByText(new RegExp(`\\b${code}\\b`))).not.toBeInTheDocument();
    }
  });

  it('la pastille de couleur est décorative : le nom accessible est le seul libellé', () => {
    const { container } = render(<PredictionResultBadge anomaly />);
    const badge = screen.getByText('Signal d’anomalie');
    expect(badge).toHaveTextContent(/^Signal d’anomalie$/);
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  });

  it('un signal d’anomalie n’utilise pas la couleur des dangers (ce n’est pas une attaque confirmée)', () => {
    render(<><PredictionResultBadge anomaly /><AlertPriorityBadge priority="critical" /></>);
    expect(screen.getByText('Signal d’anomalie').className).toContain('amber');
    expect(screen.getByText('Signal d’anomalie').className).not.toContain('rose');
    expect(screen.getByText('Critique').className).toContain('rose');
  });
});
