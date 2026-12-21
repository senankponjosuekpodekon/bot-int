import type { Metadata } from 'next';
import IntlProvider from '@/components/IntlProvider';
import LandingPageContent from '@/components/LandingPageContent';
import deMessages from '@/messages/de.json';

export const metadata: Metadata = {
  alternates: {
    canonical: '/de',
    languages: {
      'en-US': '/',
      'fr-FR': '/fr',
      'de-DE': '/de',
      'ar-AE': '/ar',
      'x-default': '/',
    },
  },
};

export default function LandingPageDE() {
  return (
    <div lang="de">
    <IntlProvider locale="de" messages={deMessages}>
      <LandingPageContent locale="de" />
    </IntlProvider>
    </div>
  );
}
