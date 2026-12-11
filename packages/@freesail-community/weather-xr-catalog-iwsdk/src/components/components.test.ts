// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The weather components against a real (headless) IWSDK world and real
 * Horizon Kit / uikit components. No renderer or GPU is needed.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentRegistry, type A2UIComponent, type ComponentId } from '@freesail/core';
import { Mesh, World, type Entity } from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import { ProgressBar as HorizonProgressBar } from '@pmndrs/uikit-horizon';
import { FreesailId, SpatialSurfaceRenderer, registerCatalog, type SpatialComponent } from '@freesail/iwsdk';
import type { RenderableSurface } from '@freesail/xr';
import { WeatherXrCatalog } from '../index.js';
import WeatherCatalogSchema from '../../../weather-catalog/src/weather-catalog.json';

let world: World;
let registry: ComponentRegistry<SpatialComponent>;
let created: Entity[];

function render(components: A2UIComponent[], dataModel: Record<string, unknown> = {}) {
  const root = world.createTransformEntity();
  const renderer = new SpatialSurfaceRenderer({
    surfaceId: 'weather',
    catalogId: WeatherXrCatalog.namespace,
    registry,
    root,
    createEntity: (object3D, parent, tag) => {
      const e = world.createTransformEntity(object3D, { parent });
      e.addComponent(FreesailId, { surfaceId: 'weather', componentId: tag.componentId as string, key: tag.key, component: tag.component });
      created.push(e);
      return e;
    },
    dispatch: () => {},
    onDataChange: () => {},
  });
  const surface: RenderableSurface = { rootId: 'root' as ComponentId, components: new Map(components.map((c) => [c.id, c])), dataModel, dataUpdateTimestamps: {} };
  renderer.render(surface);
  return { renderer, surface };
}

function entityFor(key: string): Entity {
  const e = created.find((x) => x.getValue(FreesailId, 'key') === key);
  if (!e) throw new Error(`no entity for ${key}`);
  return e;
}

/** The words shown under a component (its own panel only, not its children's). */
function words(key: string): string[] {
  const out: string[] = [];
  entityFor(key).object3D!.traverse((o) => {
    if (o instanceof Text) {
      const text = String(o.properties.peek().text ?? '');
      if (text && o.properties.peek().display !== 'none') out.push(text);
    }
  });
  return out;
}

function meshesUnder(key: string): number {
  let n = 0;
  entityFor(key).object3D!.traverse((o) => { if (o instanceof Mesh && !(o.parent instanceof Container)) n++; });
  return n;
}

beforeEach(() => {
  world = new World();
  world.registerComponent(FreesailId);
  registry = new ComponentRegistry<SpatialComponent>();
  registerCatalog(WeatherXrCatalog, registry);
  created = [];
});

describe('WeatherXrCatalog', () => {
  it('registers, every component display-only, with the 2D Weather Catalog\'s components and properties', () => {
    expect(registry.hasCatalog(WeatherXrCatalog.namespace)).toBe(true);
    const own = Object.keys(WeatherCatalogSchema.components).filter((n) => !['Row', 'Column', 'Card', 'Spacer'].includes(n)).sort();
    const xr = WeatherXrCatalog.schema.components as Record<string, unknown>;
    for (const name of own) {
      // The same schema as in 2D, word for word: agents build weather the same way for a page and a room.
      expect(JSON.stringify(xr[name])).toBe(JSON.stringify((WeatherCatalogSchema.components as Record<string, unknown>)[name]));
      expect(WeatherXrCatalog.components[name]?.gestures).toBe('display-only');
    }
    // Containers and text from the XR catalog.
    for (const name of ['Row', 'Column', 'Card', 'Text']) expect(xr[name]).toBeDefined();
  });

  it('shows a weather card: place, condition, temperature and the details given, with a 3D icon', () => {
    render([{ id: 'root', component: 'WeatherCard', location: 'London', temperature: 11.6, condition: 'partly-cloudy', humidity: 82, windSpeed: 19, feelsLike: 9 }]);
    expect(words('root')).toEqual(['London', 'Partly cloudy', '12°C', 'Feels like 9°', 'Humidity 82%', 'Wind 19 km/h']);
    expect(meshesUnder('root')).toBeGreaterThan(3);
  });

  it('shows a forecast panel of rows: day, rain chance, low and high', () => {
    render([
      { id: 'root', component: 'ForecastPanel', title: '3-Day Forecast', children: ['mon', 'tue'] },
      { id: 'mon', component: 'ForecastRow', day: 'Mon', high: 14, low: 6, condition: 'rainy', precipitation: 80 },
      { id: 'tue', component: 'ForecastRow', day: 'Tue', high: 12, low: 5, condition: 'sunny', unit: 'C' },
    ]);
    expect(words('mon')).toEqual(['Mon', '80%', '6°', '14°C']);
    expect(words('tue')).toEqual(['Tue', '5°', '12°C']);
    expect(words('root')).toContain('3-Day Forecast');
    // The rows hang under the panel.
    expect(entityFor('mon').object3D!.parent).toBeDefined();
  });

  it('shows readings: temperature, wind with its arrow, humidity, UV and air quality bands', () => {
    render([
      { id: 'root', component: 'Column', children: ['t', 'w', 'h', 'uv', 'aq'] },
      { id: 't', component: 'TemperatureDisplay', value: 72, unit: 'F', size: 'xl' },
      { id: 'w', component: 'WindIndicator', speed: 24, direction: 'NE', gustSpeed: 40, unit: 'mph' },
      { id: 'h', component: 'HumidityGauge', value: 64 },
      { id: 'uv', component: 'UVIndex', value: 7 },
      { id: 'aq', component: 'AirQuality', value: 135, pollutant: 'PM2.5' },
    ]);
    expect(words('t')).toEqual(['72°F']);
    expect(words('w')).toEqual(['24 mph  NE', 'Gusts up to 40 mph']);
    expect(words('h')).toEqual(['Humidity', '64%']);
    let bar: HorizonProgressBar | undefined;
    entityFor('h').object3D!.traverse((o) => { if (o instanceof HorizonProgressBar) bar = o; });
    expect(bar?.properties.peek().value).toBe(64);
    expect(words('uv')).toEqual(['UV Index', '7', 'High']);
    expect(words('aq')).toEqual(['Air Quality', '135', 'Unhealthy for sensitive groups', 'Main pollutant: PM2.5']);
  });

  it('shows an alert and the day\'s sunrise and sunset, and updates without rebuilding', () => {
    const { renderer, surface } = render([
      { id: 'root', component: 'Column', children: ['alert', 'sun'] },
      { id: 'alert', component: 'WeatherAlert', severity: 'warning', title: 'Storm warning', message: 'Gusts to 70 mph', expires: '6 PM' },
      { id: 'sun', component: 'SunriseSunset', sunrise: '7:12 AM', sunset: '4:18 PM', currentTime: '11:45 AM' },
    ]);
    expect(words('alert')).toEqual(['!', 'Storm warning', 'Gusts to 70 mph', 'Expires: 6 PM']);
    expect(words('sun')).toEqual(['Sunrise & Sunset', 'Sunrise', '7:12 AM', 'Sunset', '4:18 PM']);
    const panel = entityFor('alert');
    surface.components.set('alert' as ComponentId, { id: 'alert', component: 'WeatherAlert', severity: 'info', title: 'Calm tomorrow' });
    renderer.render(surface);
    expect(entityFor('alert')).toBe(panel);
    expect(words('alert')).toEqual(['i', 'Calm tomorrow']);
  });

  it('shows a weather icon as a 3D model, sized by its size', () => {
    render([{ id: 'root', component: 'WeatherIcon', condition: 'snowy', size: 'xl', animated: true }]);
    const icon = entityFor('root').object3D!;
    expect(icon.scale.x).toBeCloseTo(0.09 * 1.25) // a quarter larger than in 2D;
    expect(meshesUnder('root')).toBeGreaterThan(4);
  });

  it('shows live weather bound to the data model, a forecast row for each day, and the new weather when it changes', () => {
    // As the agent's weather skill builds it: the feed writes /weather, the components bind to it.
    const weather = (temperature: number, days: Array<{ day: string; high: number; low: number; condition: string }>) => ({
      weather: { place: 'London', unit: 'C', now: { temperature, condition: 'sunny', humidity: 65, windSpeed: 13, feelsLike: 5 }, days, source: 'Weather from Google' },
    });
    const { renderer, surface } = render([
      { id: 'root', component: 'Column', children: ['now', 'forecast', 'credit'] },
      { id: 'now', component: 'WeatherCard', location: { path: '/weather/place' }, temperature: { path: '/weather/now/temperature' }, condition: { path: '/weather/now/condition' }, feelsLike: { path: '/weather/now/feelsLike' }, humidity: { path: '/weather/now/humidity' }, windSpeed: { path: '/weather/now/windSpeed' }, unit: 'C', windUnit: 'km/h' },
      { id: 'forecast', component: 'ForecastPanel', title: 'Next days', children: { path: '/weather/days', componentId: 'day' } },
      { id: 'day', component: 'ForecastRow', day: { path: 'day' }, high: { path: 'high' }, low: { path: 'low' }, condition: { path: 'condition' }, unit: 'C' },
      { id: 'credit', component: 'Text', text: { path: '/weather/source' } },
    ] as A2UIComponent[], weather(7.2, [{ day: 'Today', high: 9, low: -2, condition: 'sunny' }, { day: 'Fri', high: 10, low: -3, condition: 'cloudy' }]));
    expect(words('now').slice(0, 3)).toEqual(['London', 'Sunny', '7°C']);
    const rows = () => created.filter((e) => e.getValue(FreesailId, 'componentId') === 'day' && e.object3D?.parent);
    expect(rows().map((e) => words(String(e.getValue(FreesailId, 'key')))[0])).toEqual(['Today', 'Fri']);
    expect(words('credit')).toEqual(['Weather from Google']);

    // Fifteen minutes later: the feed writes the new weather, and a third day.
    surface.dataModel = weather(8.4, [{ day: 'Today', high: 9, low: -2, condition: 'sunny' }, { day: 'Fri', high: 10, low: -3, condition: 'cloudy' }, { day: 'Sat', high: 12, low: 6, condition: 'rainy' }]);
    renderer.render(surface);
    expect(words('now')[2]).toBe('8°C');
    expect(new Set(rows().map((e) => words(String(e.getValue(FreesailId, 'key')))[0]))).toEqual(new Set(['Today', 'Fri', 'Sat']));
  });
});
