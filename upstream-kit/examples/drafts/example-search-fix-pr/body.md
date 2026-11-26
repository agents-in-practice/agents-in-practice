## Problem

Searching the sample catalog for `blue cup` misses an item named "Cup, blue".

## Change

Match each query word against the item name independently.

## Verification

In a catalog containing "Cup, blue" and "Blue plate", enter `blue cup`. The base returns an empty list. The change returns only "Cup, blue". The regression test repeats the search with the words reversed.
