// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/**
 * trigger-stoplist.txt is the master copy (the module and the messenger-api
 * publish check use the same file). tsc does not ship a .txt, so the words are
 * repeated here and a test pins this list to the file.
 */
export const TRIGGER_STOPLIST: readonly string[] = `
room
grade
class
classes
lesson
lessons
page
pages
track
batch
level
unit
term
week
day
number
no
id
order
ref
at
in
on
to
is
it
me
my
we
you
the
and
for
with
from
note
notes
task
tasks
test
exam
book
song
part
slot
time
date
hour
minute
session
group
team
form
set
step
item
type
code
name
email
hall
floor
block
seat
row
roll
mark
marks
score
scale
chord
key
bar
beat
`
  .trim()
  .split(/\s+/);

const STOP = new Set(TRIGGER_STOPLIST);

/** True when every word of the trigger is a stoplisted common word (so "room" and "my class" are refused, "hit me up" is not). */
export const isStoplisted = (trigger: string): boolean =>
  trigger
    .toLowerCase()
    .split(/[\s.]+/)
    .filter((w) => w !== "")
    .every((w) => STOP.has(w));
