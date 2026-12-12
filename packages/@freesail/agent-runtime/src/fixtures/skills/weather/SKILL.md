---
name: weather
description: Weather for any place, now or by the day; never make weather up.
mcp: https://weather.example.com/mcp
mcp-header: X-Api-Key: ${WEATHER_API_KEY}
tools: lookup_weather
local-times: timeZone
omit: moonEvents, iconUri
---

# Weather

Look the weather up with lookup_weather before saying anything about it.
