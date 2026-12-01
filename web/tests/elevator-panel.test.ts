import { describe, expect, it } from 'vitest';
import { bigDigit, columnsFor, elevatorPage, floorCells, smallDigit, LOBBY_CELL } from '../src/ui/parity/elevator-panel';

describe('ElevatorPanel.uia pages (client.dll 0x620ae560 / 0x620ad5c0)', () => {
  it('picks the column count that leaves the fullest last page', () => {
    expect(columnsFor(1, 2)).toBe(1); // 1 floor over: 1 % 5 = 1 is the best remainder (ties keep the first)
    expect(columnsFor(1, 6)).toBe(2); // 5: 5 % 10 = 5
    expect(columnsFor(1, 21)).toBe(3); // 20: 20 % 15 = 5
    expect(columnsFor(1, 19)).toBe(4); // 18: 3, 8, 3, 18
    expect(columnsFor(1, 61)).toBe(4); // 60 divides by every page size
  });
  it('fills a page bottom-up from its start; floor 1 and floors past the top are off', () => {
    const p = elevatorPage(1, 4); // 3 over: 3 % 5 = 3 → 1 column, pages of 5
    expect([p.cols, p.size]).toEqual([1, 5]);
    expect(p.cells.map((c) => [c.floor, c.live, c.row])).toEqual([[1, false, 0], [2, true, 1], [3, true, 2], [4, true, 3], [5, false, 4]]);
    expect(p.prev).toBeNull();
    expect(p.next).toBeNull();
  });
  it('pages with Previous / Next and their ranges', () => {
    const p = elevatorPage(1, 19); // 4 columns, pages of 20
    expect(p.next).toBeNull();
    const q = elevatorPage(1, 12); // 11: 1, 1, 11, 11 → 3 columns, pages of 15
    expect([q.cols, q.size, q.next]).toEqual([3, 15, null]);
    const r = elevatorPage(1, 33); // 32: 2, 2, 2, 12 → 4 columns, 20 a page
    expect(r.next).toEqual({ from: 21, to: 33 });
    const r2 = elevatorPage(1, 33, 21);
    expect(r2.prev).toEqual({ from: 1, to: 20 });
    expect(r2.next).toBeNull();
    expect(r2.cells.filter((c) => c.live).map((c) => c.floor)).toEqual(Array.from({ length: 13 }, (_, i) => 21 + i));
  });
});

describe('the panel texture cells', () => {
  it('draws floor numbers, the floor display and the small range digits from c00000d6', () => {
    expect(floorCells(7)).toEqual([{ x: 354, y: 432, w: 32, h: 32 }]); // the layout's own Elevator_Number_Accept cell
    expect(floorCells(2)).toEqual([{ x: 354, y: 399, w: 32, h: 32 }]);
    expect(floorCells(14)).toEqual([{ x: 19, y: 465, w: 16, h: 32 }, { x: 70, y: 465, w: 16, h: 32 }]);
    expect(bigDigit(9)).toEqual({ x: 266, y: 429, w: 21, h: 35 }); // Elevator_Floor_Ones' own cell
    expect(LOBBY_CELL.x).toBe(46);
    expect(smallDigit(0, 465, 13, 19)).toEqual({ x: 342, y: 465, w: 13, h: 19 }); // Elevator_From_Ones_Next's own cell
  });
});
