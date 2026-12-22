import type { Metadata } from 'next';
import IntlProvider from '@/components/IntlProvider';
import LandingPageContent from '@/components/LandingPageContent';
import frMessages from '@/messages/fr.json';

export const metadata: Metadata = {
  alternates: {
    canonical: '/fr',
    languages: {
      'en-US': '/',
      'fr-FR': '/fr',
      'de-DE': '/de',
      'ar-AE': '/ar',
      'x-default': '/',
    },
  },
};

export default function LandingPageFR() {
  return (
    <div lang="fr">
    <IntlProvider locale="fr" messages={frMessages}>
      <LandingPageContent locale="fr" />
    </IntlProvider>
    </div>
  );
}
