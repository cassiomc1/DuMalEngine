import { describe, it, expect } from 'vitest';
import { BlockMap, DISTRICT_POLLUTION, DistrictSurvey, createPrng } from '../index';

describe('BlockMap — MicropolisCore block layers', () => {
  it('stores blocks column-major and reads a default off the map', () => {
    const map = new BlockMap(8, 6, 2, 7);
    expect(map.cols).toBe(4);
    expect(map.rows).toBe(3);

    map.set(1, 2, 5);
    expect(map.data[1 * map.rows + 2]).toBe(5); // column-major, as the original stores it
    expect(map.get(1, 2)).toBe(5);
    expect(map.get(-1, 0)).toBe(7); // off the map: the default value
    expect(map.get(4, 0)).toBe(7);

    expect(map.worldGet(3, 5)).toBe(5); // cell (3, 5) is block (1, 2)
    map.worldSet(7, 5, 9);
    expect(map.get(3, 2)).toBe(9);
    map.worldSet(8, 0, 1); // off the map: nothing is stored
    expect(map.get(4, 0)).toBe(7);

    expect(map.maximum()).toBe(9);
    map.clear();
    expect(map.get(3, 2)).toBe(7);
    expect(map.maximum()).toBe(7);

    const copy = map.clone();
    map.set(0, 0, 3);
    expect(copy.get(0, 0)).toBe(7);
    map.copyTo(copy);
    expect(copy.get(0, 0)).toBe(3);
  });
});

describe('DistrictSurvey — MicropolisCore scan', () => {
  it('gathers population around its zones and finds their centre of mass', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40 });
    expect(survey.setCell(10, 12, { kind: 'residential', population: 4 })).toBe(true);
    survey.setCell(20, 12, { kind: 'residential', population: 4 });
    expect(survey.setCell(40, 12, { kind: 'residential', population: 4 })).toBe(false);

    const report = survey.survey();
    expect(report.cityCenter).toEqual({ x: 15, y: 12 });
    expect(report.population).toBeGreaterThan(0);
    expect(survey.populationAt(10, 12)).toBeGreaterThan(0);
    expect(survey.populationAt(20, 12)).toBeGreaterThan(0);
    expect(survey.populationAt(30, 30)).toBe(0);
    expect(survey.getCell(10, 12)).toEqual({ kind: 'residential', population: 4 });
    expect(survey.getCell(30, 30)).toBeNull();
  });

  it('leaves an empty district flat: no hot spot, no land value, centre in the middle', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40 });
    const report = survey.survey();
    expect(report.cityCenter).toEqual({ x: 20, y: 20 });
    expect(report.population).toBe(0);
    expect(report.pollutionAverage).toBe(0);
    expect(report.crimeAverage).toBe(0);
    expect(report.landValueAverage).toBe(0);
    expect(report.pollutionHotspot).toBeNull();
    expect(report.crimeHotspot).toBeNull();
    expect(survey.pollutionAt(10, 10)).toBe(0);
    expect(survey.fireCoverageAt(10, 10)).toBe(0);
  });

  it('pollutes from what stands on the ground and remembers the worst block', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40, random: () => 0.9 });
    survey.setCell(10, 10, { kind: 'power' });
    survey.setCell(30, 30, { kind: 'road' });
    survey.setCell(20, 20, { kind: 'radiation' });

    const report = survey.survey();
    expect(DISTRICT_POLLUTION.power).toBe(100);
    expect(DISTRICT_POLLUTION.road).toBe(50);
    expect(DISTRICT_POLLUTION.residential).toBe(0);

    expect(survey.pollutionAt(10, 10)).toBeGreaterThan(0);
    expect(survey.pollutionAt(10, 10)).toBeGreaterThan(survey.pollutionAt(30, 30));
    // The 4 × 4 block of the worst cell, as pollutionMaxX/Y report it.
    expect(report.pollutionHotspot).toEqual({ x: 20, y: 20 });
    expect(report.pollutionAverage).toBeGreaterThan(0);
  });

  it('prices the land near the centre above the outskirts and leaves empty ground at zero', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40 });
    for (let x = 12; x < 18; x++) {
      for (let y = 12; y < 18; y++) survey.setCell(x, y, { kind: 'residential', population: 2 });
    }
    survey.setCell(36, 36, { kind: 'residential', population: 2 });

    const report = survey.survey();
    expect(survey.landValueAt(14, 14)).toBeGreaterThan(100);
    expect(survey.landValueAt(14, 14)).toBeGreaterThan(survey.landValueAt(36, 36));
    expect(survey.landValueAt(36, 36)).toBeGreaterThan(0);
    expect(survey.landValueAt(2, 2)).toBe(0);
    expect(report.landValueAverage).toBeGreaterThan(0);
    expect(survey.terrainAt(14, 14)).toBeGreaterThan(0);
  });

  it('breeds crime away from the centre and takes it down under a patrol', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40 });
    for (let x = 2; x < 8; x++) {
      for (let y = 2; y < 8; y++) survey.setCell(x, y, { kind: 'residential', population: 3 });
    }
    for (let x = 36; x < 39; x++) {
      for (let y = 36; y < 39; y++) survey.setCell(x, y, { kind: 'residential', population: 3 });
    }

    survey.survey();
    const before = survey.crimeAt(37, 37);
    expect(before).toBeGreaterThan(0);
    expect(survey.policeCoverageAt(37, 37)).toBe(0);

    survey.addStation({ kind: 'police', x: 37, y: 37, radius: 8 });
    survey.survey();
    expect(survey.policeCoverageAt(37, 37)).toBeGreaterThan(0);
    expect(survey.policeCoverageAt(2, 2)).toBe(0);
    expect(survey.crimeAt(37, 37)).toBeLessThan(before);
    expect(survey.crimeAt(37, 37)).toBeGreaterThanOrEqual(0);

    survey.clearStations();
    survey.survey();
    expect(survey.crimeAt(37, 37)).toBeGreaterThan(survey.policeCoverageAt(37, 37));
    expect(survey.policeCoverageAt(37, 37)).toBe(0);
  });

  it('covers what a station reaches and nothing beyond it', () => {
    const survey = new DistrictSurvey({ width: 40, height: 40 });
    survey.addStation({ kind: 'fire', x: 10, y: 10, radius: 6 });
    survey.setCell(10, 10, { kind: 'fire' });
    survey.survey();

    expect(survey.fireCoverageAt(10, 10)).toBeGreaterThan(0);
    expect(survey.fireCoverageAt(11, 10)).toBeGreaterThan(0);
    expect(survey.fireCoverageAt(30, 30)).toBe(0);
    // A fire station is no patrol.
    expect(survey.policeCoverageAt(10, 10)).toBe(0);
    expect(survey.pollutionAt(10, 10)).toBeGreaterThan(0);
  });

  it('takes one survey every period ticks', () => {
    const survey = new DistrictSurvey({ width: 16, height: 16, period: 4 });
    survey.setCell(8, 8, { kind: 'residential', population: 2 });

    expect(survey.update(3)).toBeNull();
    expect(survey.cycle).toBe(3);
    expect(survey.report).toBeNull();

    const report = survey.update(1);
    expect(report).not.toBeNull();
    expect(report?.cycle).toBe(4);
    expect(survey.report).toBe(report);
    expect(survey.update(3)).toBeNull();
    expect(survey.update(1)?.cycle).toBe(8);

    survey.clear();
    expect(survey.getCell(8, 8)).toBeNull();
    expect(survey.populationAt(8, 8)).toBe(0);
  });

  it('replays a district identically with a seeded source', () => {
    const run = (): number[] => {
      const prng = createPrng('districts/old-town').fork('hotspot');
      const survey = new DistrictSurvey({ width: 24, height: 24, random: () => prng.next() });
      for (let index = 0; index < 20; index++) {
        survey.setCell(6 + (index % 5), 6 + (index % 4), { kind: 'residential', population: 3 });
      }
      survey.setCell(18, 18, { kind: 'power' });
      const report = survey.survey();
      return [
        report.population,
        report.pollutionAverage,
        report.crimeAverage,
        report.landValueAverage,
        report.pollutionHotspot?.x ?? -1,
        report.pollutionHotspot?.y ?? -1,
      ];
    };
    expect(run()).toEqual(run());
  });
});
