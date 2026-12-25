// Where a server's connection comes from, as Netlify gives it with the request: the country and the nearest town. The town
// is a guess from the provider's address, often the nearest big city, never a street. Nothing is asked of another service.
export interface Geo {
  country?: { code?: string; name?: string };
  city?: string;
  subdivision?: { code?: string; name?: string };
}

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** "VN · Vietnam"; empty when unknown. */
export const countryOf = (geo?: Geo): string => {
  const code = clean(geo?.country?.code, 3);
  const name = clean(geo?.country?.name, 60);
  return code ? code + (name ? ' · ' + name : '') : '';
};

/** "Parramatta, New South Wales"; empty when unknown. */
export const cityOf = (geo?: Geo): string => {
  const city = clean(geo?.city, 60);
  const region = clean(geo?.subdivision?.name, 60);
  return [city, region !== city ? region : ''].filter(Boolean).join(', ');
};
