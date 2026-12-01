# Item stacks

## Which items stack

The 7.6005 client decides with `isStackable` (`client.dll` `0x625d9f90`). An item stacks when **any** of the following is true:

- its template has `InvItem/IsAConsumable` (checked by `0x625d9d10`, attribute string at `0x628dc5b8`);
- it has a `CodeFragment` component (checked by `0x625d93e0`, string at `0x6288bfe8`), which covers Code Bits and code fragments;
- it has `InvItem/IsStackable` (string at `0x628dc5ec`).

`research/items/extract_stackable.py` applies the same rule to the GOB read-only and writes `data/stackable_items.json`. That file lists 1,370 items: 389 consumables, 515 code fragments and 761 `IsStackable` items, some overlapping.

`ItemStacks.IsStackable` now uses this set. If the file is missing it falls back to the old hand list. The old list (Code Bits, fragment ranges, `ConsumableItems`) is entirely covered by the client's rule, which also stacks:

- the exile weapons (Wooden Stake, Silver Bullet, Holy Water), which corpse loot drops often;
- other consumables;
- mission and archive tokens;
- RSI items;
- Kuno shuriken;
- event and RP items.

## How many fit in a stack

A stack's size travels in the item descriptor as `(count - 1) << 18`. All 16 places in `client.dll` that read it shift right by `0x12` and mask with `0x1f` (for example `0x621db73c`), so the client shows `((descriptor >> 18) & 31) + 1`. **A stack therefore holds at most 32.** A 33rd item would wrap and show as 1.

`ItemStacks.MaxStack` is now 32, down from 64, and every merge, split, loot claim, vendor buy, trade and storage path uses it. The retail `69 01` stack updates in the captures never exceed 18.

An older inventory row above 32 keeps its count in the database. It is sent as a full 32, gets no vendor-buyback receipt, and takes no further merges.

## Tests

- `ItemStackTests` covers the rule for Code Bits, fragments, pills, exile weapons and plain gear; checks that the client rule covers every item the old list stacked; and checks the 32-item amount byte `0x7c`.
- `VendorBuybackTests` and `CentralStorageTests` now use 32.
- Headless `item-stacks-client-rule` seeds Code Bit 1 ×31 and one Wooden Stake. It checks that `?additem 2504` merges the stake into its stack (`69 01`), that Code Bit 1 fills to 32, and that the 33rd starts a new slot (`5e`).
- NativeQa mode `item-stacks` runs the same steps in the stock client.
