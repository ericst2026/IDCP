// Data catalog → Search: a placeholder for now (search over dataset metadata and contents comes later).
// The top bar's search (GlobalSearch.jsx) stays as it is.
import { useTranslation } from 'react-i18next';

export default function Search() {
  const { t } = useTranslation('data');
  return (
    <div>
      <h1>{t('searchPage.title')}</h1>
      <p className="muted">{t('searchPage.coming')}</p>
    </div>
  );
}
