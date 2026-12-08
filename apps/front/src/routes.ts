export const AppRoutes = {
  HOME: '/',
  CALLBACK: '/callback',
  DASHBOARD: '/dashboard',
  CONFORMITE_DASHBOARD: '/suivi-regulier/conformite',
  CONTROLE: '/controle/:depotId',
  DEPOT_UPLOAD: '/depot/upload',
  DEPOT_UPLOAD_RECAP: '/depot/upload/recap',
  DEPOT_DOWNLOAD: '/depot/download',
  DEPOT_EXPORTS: '/depot/download/exports',
  DEPOT_DETAILS: '/depot/details',
  REFERENTIEL: '/referentiel',
  REFERENTIEL_POINTS_DE_MESURE: '/referentiel/points-de-mesure',
  MOCK_AUTHORIZATION: '/mock_authorization',
  EVENEMENT_DASHBOARD: '/suivi-regulier/evenement',
  BILAN_DASHBOARD: '/suivi-regulier/bilan',
  TRANSMISSION_AS_RETARD_DASHBOARD: '/suivi-regulier/transmission-as-retard',
  ACCESSIBILITY: '/accessibilite',
  DESIGN_SYSTEM: '/design-system',
} as const;

export const getControleRoute = (depotId: string) => `/controle/${depotId}`;
