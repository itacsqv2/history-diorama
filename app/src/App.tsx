import { format, PRESENT, PRECISION } from '@diorama/time';
import { t } from './messages';

export function App() {
  return (
    <main className="shell">
      <h1>{t('app.name')}</h1>
      <p>{t('app.tagline')}</p>
      <p data-testid="present">{t('app.today', { year: format(PRESENT, PRECISION.year, 'en') })}</p>
    </main>
  );
}
