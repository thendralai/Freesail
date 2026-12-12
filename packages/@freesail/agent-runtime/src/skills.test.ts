// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSkillSet, inlineRefs, loadSkills, localTime, parseSkill, resolveHeaders, skillToolDescription, shapeResult, type RemoteTool } from './skills.js';

const SKILLS = fileURLToPath(new URL('./fixtures/skills/', import.meta.url));
const WEATHER = readFileSync(`${SKILLS}weather/SKILL.md`, 'utf8');

describe('skills: SKILL.md', () => {
  it('reads the weather skill: its name, description, server, key header, tools and time zone field', () => {
    const skill = parseSkill(WEATHER);
    expect(skill.name).toBe('weather');
    expect(skill.description).toMatch(/never make weather up/);
    expect(skill.mcp).toBe('https://weather.example.com/mcp');
    expect(skill.headers).toEqual(['X-Api-Key: ${WEATHER_API_KEY}']);
    expect(skill.tools).toEqual(['lookup_weather']);
    expect(skill.localTimes).toBe('timeZone');
    expect(skill.omit).toContain('moonEvents');
    expect(skill.body.startsWith('# Weather')).toBe(true);
  });

  it('refuses a file without frontmatter or a name', () => {
    expect(() => parseSkill('# Just text')).toThrow(/frontmatter/);
    expect(() => parseSkill('---\ndescription: x\n---\nbody')).toThrow(/name/);
  });

  it('fills header keys from the environment, or says which are missing', () => {
    expect(resolveHeaders(['X-Key: ${K}', 'Accept: x'], { K: 'secret' })).toEqual({ headers: { 'X-Key': 'secret', Accept: 'x' } });
    expect(resolveHeaders(['X-Key: ${K}'], {})).toEqual({ missing: ['K'] });
  });

  it('leaves a skill off when its key is not set, without reaching its server', async () => {
    const set = await loadSkills(SKILLS, {});
    expect(set.names).not.toContain('weather');
    expect(set.prompt).not.toContain('weather');
  });

  it('loads a skill with tools of its own (an extension), no key or server needed, and opens them per session', async () => {
    const opened: string[] = [];
    const set = await loadSkills(SKILLS, {}, {
      notes: {
        tools: ['take_note'],
        open: () => ({ session }) => {
          opened.push(String((session as { sessionId?: string }).sessionId));
          return { tools: [{ name: 'take_note', description: 'Keep a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, call: async (args) => `Noted: ${String(args['text'])}` }], dispose: () => {} };
        },
      },
    });
    expect(set.names).toEqual(['notes']);
    expect(set.prompt).toMatch(/- notes: .* \(tools: take_note\)/);
    const session = set.openSession({ session: { sessionId: 's1' } as never });
    expect(opened).toEqual(['s1']);
    expect(await session.tools[0]!.call({ text: 'milk' })).toBe('Noted: milk');
  });
});

describe('skills: tools', () => {
  const lookup: RemoteTool = {
    name: 'lookup_weather',
    description: 'Retrieves weather for a location.\n**Rules:** a very long manual…',
    inputSchema: {
      type: 'object',
      $defs: {
        LatLng: { type: 'object', properties: { latitude: { type: 'number' }, longitude: { type: 'number' } } },
        Location: { type: 'object', properties: { address: { type: 'string' }, latLng: { $ref: '#/$defs/LatLng', description: 'A point' } } },
        Node: { type: 'object', properties: { next: { $ref: '#/$defs/Node' } } },
      },
      properties: {
        location: { $ref: '#/$defs/Location' },
        capabilities: { type: 'array', items: { type: 'string', enum: ['WEATHER', 'AIR_QUALITY'] } },
        chain: { $ref: '#/$defs/Node' },
      },
      required: ['location'],
    },
  };

  it('writes out $refs, keeping the description beside a ref, and stops a ref that loops', () => {
    const schema = inlineRefs(lookup.inputSchema) as any;
    expect(schema.$defs).toBeUndefined();
    expect(schema.properties.location.properties.address).toEqual({ type: 'string' });
    expect(schema.properties.location.properties.latLng).toMatchObject({ type: 'object', description: 'A point', properties: { latitude: { type: 'number' } } });
    expect(schema.properties.chain.properties.next).toEqual({ type: 'object' });
  });

  it('gives a skill tool the server\'s first line and points at the skill', () => {
    expect(skillToolDescription('weather', lookup.description)).toBe('Retrieves weather for a location. Part of the "weather" skill: read it with read_skill before your first call.');
    expect(skillToolDescription('weather', 'x '.repeat(300)).length).toBeLessThan(500);
  });

  it('names the skills in the prompt, reads one with read_skill, and calls its tools with local times', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const set = buildSkillSet([{
      file: parseSkill(WEATHER),
      tools: [lookup],
      call: async (name, args) => {
        calls.push([name, args]);
        return JSON.stringify({ timeZone: 'Europe/Paris', weather: { sunEvents: { sunriseTime: '2026-11-13T07:01:00Z' }, date: { year: 2026, month: 11, day: 13 } } });
      },
    }]);
    expect(set.prompt).toMatch(/## Skills/);
    expect(set.prompt).toMatch(/- weather: Weather for any place.* \(tools: lookup_weather\)/);
    expect(set.tools.map((t) => t.name)).toEqual(['read_skill', 'lookup_weather']);

    const instructions = await set.tools[0]!.call({ name: 'weather' });
    expect(instructions).toMatch(/^# Skill: weather/);
    expect(instructions).toMatch(/Look the weather up with lookup_weather/);

    const result = JSON.parse(await set.tools[1]!.call({ location: { address: 'Paris, France' }, capabilities: ['WEATHER'] }));
    expect(calls).toEqual([['lookup_weather', { location: { address: 'Paris, France' }, capabilities: ['WEATHER'] }]]);
    expect(result.weather.sunEvents.sunriseTime).toBe('2026-11-13T07:01:00Z (local: Fri 13 Nov, 8:01 AM)');
    expect(result.weather.date.weekday).toBe('Friday');
  });
});

describe('skills: local times', () => {
  it('writes a UTC time in the place\'s time zone, across the date line too', () => {
    expect(localTime('2026-11-13T16:13:56.402157440Z', 'Europe/London')).toBe('Fri 13 Nov, 4:13 PM');
    expect(localTime('2026-11-13T20:30:00Z', 'Asia/Tokyo')).toBe('Sat 14 Nov, 5:30 AM');
  });

  it('leaves results alone that are not JSON or name no known time zone, and hourly dates without a weekday', () => {
    const zone = { localTimes: 'timeZone' };
    expect(shapeResult('Error: no such place', zone)).toBe('Error: no such place');
    const noZone = JSON.stringify({ t: '2026-11-13T07:00:00Z' });
    expect(shapeResult(noZone, zone)).toBe(noZone);
    expect(shapeResult(JSON.stringify({ timeZone: 'Nowhere/Else', t: '2026-11-13T07:00:00Z' }), zone)).toContain('"t":"2026-11-13T07:00:00Z"');
    const hourly = JSON.parse(shapeResult(JSON.stringify({ timeZone: 'UTC', dateTime: { year: 2026, month: 11, day: 12, hours: 15 } }), zone));
    expect(hourly.dateTime.weekday).toBeUndefined();
  });
});

describe('skills: results', () => {
  it('leaves out the omitted fields wherever they are, and writes JSON compact', () => {
    const text = JSON.stringify({ weather: { temperature: 7, moonEvents: { moonPhase: 'FULL' } }, airQuality: { hourlyResults: [{ value: 3, healthRecommendations: { x: 'long' } }] } }, null, 2);
    expect(shapeResult(text, { omit: ['moonEvents', 'healthRecommendations'] })).toBe('{"weather":{"temperature":7},"airQuality":{"hourlyResults":[{"value":3}]}}');
  });
});
