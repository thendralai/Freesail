# @freesail-community/weather-xr-catalog-iwsdk

The Weather Catalog for headsets, implemented for the Immersive Web SDK (IWSDK). It has the same components and properties as the [Weather Catalog](../weather-catalog) for 2D apps, so an agent builds a weather view the same way for a page and for a room. In a headset the panels are drawn with Meta's Horizon Kit, and the weather icons are small 3D models: a sun whose rays turn, rain and snow that fall, lightning that flashes now and then, fog and wind that drift.

| Component | What it shows |
| --- | --- |
| `WeatherCard` | A place's current conditions: temperature, condition, feels-like, humidity and wind, on a card coloured by the condition, with a 3D icon |
| `ForecastPanel` | A titled panel holding `ForecastRow`s |
| `ForecastRow` | One day: its name, icon, chance of rain, low and high |
| `TemperatureDisplay` | A temperature in large type |
| `WeatherIcon` | A condition as a 3D model (`animated` makes it move gently) |
| `WindIndicator` | Wind speed, an arrow for its direction, and gusts |
| `HumidityGauge` | Humidity on Meta Horizon's progress bar |
| `UVIndex` | The UV index, its band (Low to Extreme) and the scale |
| `AirQuality` | The air-quality index, its band, the scale and the main pollutant |
| `WeatherAlert` | A warning or advisory, coloured by severity |
| `SunriseSunset` | Sunrise and sunset, with the sun on the day's arc at `currentTime` |

`Row`, `Column`, `Card` and `Text`, and the functions `formatString`, `formatNumber`, `formatDate` and `now`, come from the Freesail XR catalog (`@freesail/xr-catalog-iwsdk`). All of the weather components only show: nothing is pressed or moved. As with every Freesail XR catalog, the agent never sets positions or sizes: the headset decides where each surface goes and how big it is.

Its catalog id is `https://freesail.ai/catalogs/weather-xr-catalog.json`.

## Usage

```ts
import { FreesailXR } from '@freesail/iwsdk';
import { XRCatalog } from '@freesail/xr-catalog-iwsdk';
import { WeatherXrCatalog } from '@freesail-community/weather-xr-catalog-iwsdk';

new FreesailXR({ world, gateway: '', catalogs: [XRCatalog, WeatherXrCatalog] }).start();
```

## Development

```bash
npm run build    # tests, then prepares and validates the catalog, then compiles
npm test
```

`src/components/components.json` holds the weather components' schemas, the same as the 2D Weather Catalog's; `src/includes/catalog.include.json` names what comes from the XR catalog. `freesail prepare catalog` merges them into `src/weather-xr-catalog.json`.

Freesail is not affiliated with or endorsed by Meta. Immersive Web SDK, Horizon and Quest are Meta's.
