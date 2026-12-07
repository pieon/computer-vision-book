// Self-check for the reading tracker's matcher. Run: node src/reading.test.js (prints "ok", or throws on a failure)
import assert from 'node:assert/strict'
import { isRead, readWords, soundRead, splitAtPause, talkIn, variants } from './reading.js'

const read = (line, heard) => isRead(variants(line), heard).read

assert.ok(read('Zoe ran to the park.', 'zoe ran to the park'), 'exact')
assert.ok(read('The big brown dog jumped over the fence.', 'the big dog jumped over the fence'), 'one word skipped')
assert.ok(read('Wilbur looked at Charlotte.', 'wilber looked at charlotte'), 'name misheard by one letter')
assert.ok(read('Zoe ran to the park.', 'um zoe zoe ran ran to the uh park'), 'repeats and fillers')
assert.ok(!read('Zoe ran to the park.', 'can I have a snack please'), 'unrelated speech')
assert.ok(!read('The big brown dog jumped over the fence.', 'the big'), 'only started')

assert.ok(read('She had 3 cats.', 'she had three cats'), 'number')
assert.ok(read('It was the 1st day of school.', 'it was the first day of school'), 'ordinal')
assert.ok(read('There were 21 balloons.', 'there were twenty one balloons'), 'two-word number')
assert.ok(read('I can’t go.', 'i can not go'), 'contraction, curly apostrophe')
assert.ok(read("I can't go.", "i can't go"), 'contraction as written')
assert.ok(read("They're here and it's fun.", 'they are here and it is fun'), "'re and pronoun 's")

assert.deepEqual(variants("Zoe's hat"), [['zoes', 'hat']], "possessive 's left alone")
assert.equal(variants('She ran 3.5 miles.').length, 1, 'decimal left as is')
assert.ok(read('...', ''), 'line with no words')

// which words matched (for logging)
const skipped = isRead(variants('The big brown dog jumped over the fence.'), 'the big dog jumped over the fence')
assert.deepEqual(skipped.missed, ['brown'], 'skipped word reported as missed')
assert.equal(skipped.matches.length, 7)
assert.deepEqual(isRead(variants('Wilbur looked at Charlotte.'), 'wilber looked at charlotte').matches[0],
  { book: 'wilbur', heard: 'wilber' }, 'fuzzy pair keeps both spellings')
const notYet = isRead(variants('She had 3 cats.'), 'she had')
assert.ok(!notYet.read && notYet.share === 0.5, 'not read yet still reports progress')
assert.deepEqual(notYet.missed, ['3', 'cats'])
assert.deepEqual(isRead(variants('Zoe ran to the park.'), 'um zoe ran to the big park').unmatched, ['um', 'big'],
  'heard words that matched nothing')
assert.deepEqual(isRead(variants('I’m going to help with our wash.'), 'i am going to help with our wash').unmatched,
  ['i', 'am'], 'first passing variant is the as-written one, so "i am" is unmatched there')

// sound-alikes and split/joined words
assert.ok(read('Wilbur looked at Charlotte.', 'wilbur looked at sharlot'), 'same sound, different spelling')
assert.ok(read('The knight rode home.', 'the night rode home'), 'silent letter')
assert.ok(read('Wilbur ran.', 'will bur ran'), 'one word heard as two')
assert.deepEqual(isRead(variants('Wilbur ran.'), 'will bur ran').matches[0], { book: 'wilbur', heard: 'will bur' }, 'split pair keeps both words')
assert.deepEqual(isRead(variants('Wilbur ran.'), 'will bur ran').unmatched, [], 'both halves of the split are used')
assert.ok(read('He went in to the house.', 'he went into the house'), 'two words heard as one')
assert.ok(!read('Zoe ate a pie.', 'zoe it i'), 'tiny sound-alikes do not count')
assert.ok(!read('Wilbur looked at Charlotte.', 'can we go outside now'), 'unrelated speech still fails')

// 2026-11-27 misses: word-level tweaks and the back part of the line
assert.ok(read('she exclaimed.', 'she explained'), 'long word two letters off')
assert.ok(read('Corduroy waited patiently.', 'portrait weighted patient'), 'short line, mostly misheard')
// accepted misses: last word misheard and under 80% (the CA hybrid and the 60% rule were dropped for a simpler check)
assert.ok(!read('Then he saw a huge stack of colorful clothes in a laundry bag.', 'then he saw a huge stack of healthy clothes in the laundry room'), 'accepted miss: 77%, last word misheard')
assert.ok(!read('Then he saw a huge stack of colorful clothes in a laundry bag.', 'then he saw a huge um stack wait of healthy clothes oh in the laundry room'), 'accepted miss: stumbling reader')
assert.ok(!read("He unbuttoned Corduroy's shoulder straps and put his overalls in the dryer.", "he unbuttoned corduroy's shoulders wraps and put the his oval in the front"), 'accepted miss: many small mishearings')
assert.ok(!read('Without hesitating, he climbed inside the bag, which was filled with pieces of wet laundry.', 'with just filled with pieces of wet mop'), 'accepted miss: start lost and last word misheard')
assert.ok(read('Without hesitating, he climbed inside the bag, which was filled with pieces of wet laundry.', 'which was filled with pieces of wet laundry'), 'start of the line lost: back part')
assert.ok(isRead(variants('she exclaimed.'), 'she explained').how, 'how is reported')
assert.ok(!read('she exclaimed.', "it's clean"), 'misheard short line')
assert.ok(!read('she exclaimed.', 'chicks claim'), 'misheard short line 2')
assert.ok(!read('Lisa was reluctant to leave without Corduroy, but her mother insisted.', 'lisa was the'), 'only started a long line')
assert.ok(!read('The big brown dog jumped over the fence.', 'the big dog jumped'), 'only started, half the words')

// outside: talk before / after the line, not mishearings inside it
const out = (line, heard) => isRead(variants(line), heard).outside
assert.deepEqual(out('Zoe ran to the park.', 'zoe ran to the park can i have a snack').after, ['can', 'i', 'have', 'a', 'snack'])
assert.deepEqual(out('Zoe ran to the park.', 'um wait what zoe ran to the park').before, ['wait', 'what'], 'fillers dropped')
assert.deepEqual(out('Zoe ran to the park.', 'can i have a snack please'), { before: [], after: ['can', 'i', 'have', 'a', 'snack', 'please'] })
assert.deepEqual(out('Then he saw a huge stack of colorful clothes in a laundry bag.', 'then he saw a huge stack of healthy clothes in the laundry room'),
  { before: [], after: ['room'] }, 'substitutions inside the line are not talk')
assert.deepEqual(out('When the time came for Lisa to fetch her bear, he was gone.', 'pet her bare us'), { before: ['pet'], after: ['us'] })

// talkIn: words that are the next lines being read are not talk
const talk = (line, next, heard) => talkIn(variants(line), variants(next), heard)
assert.deepEqual(talk('"Pockets?"', 'said Corduroy to himself. "I don\'t have a pocket!" He slid off the chair.', 'buckets set corduroy to himself'), [], 'next line, misheard')
assert.deepEqual(talk('she explained.', '"May I look around?" "Certainly," said the manager.', 'maybe i look around'), [], 'tracker a line behind')
assert.deepEqual(talk('"Certainly,"', 'said the manager. "My customers are always leaving things."', 'certainly said the manager'), [], 'short next line')
assert.deepEqual(talk('"Certainly,"', 'said the manager. "My customers are always leaving things."', 'certainly i like his overalls'), ['i', 'like', 'his', 'overalls'], 'real talk')
assert.deepEqual(talk('"Pockets?"', 'said Corduroy to himself.', 'pockets wow said corduroy to himself thats funny'), ['thats', 'funny'], 'talk around the next line')
assert.deepEqual(talkIn(variants('Zoe ran to the park.'), [], 'zoe ran to the park can i have a snack'), ['can', 'i', 'have', 'a', 'snack'], 'no next lines')

// readWords: karaoke, only the words read
const said = (line, heard) => readWords(line, heard).sort((a, b) => a - b)
assert.deepEqual(said('Then he saw a huge stack', ''), [])
assert.deepEqual(said('Then he saw a huge stack', 'then he saw'), [0, 1, 2])
assert.deepEqual(said('"Pockets?" said Corduroy to himself.', 'buckets said corduroy to himself'), [0, 1, 2, 3, 4], 'mishearing by sound')
assert.deepEqual(said('Then he saw a huge stack', 'then he a stack'), [0, 1, 3, 5], 'skipped words stay unlit')
assert.deepEqual(said('The bag—the very bag Corduroy had discovered!', 'the bag the very'), [0, 1, 2], 'dash joins words as words() does')
// soundRead: a sound line passes on one loosely similar word, not on unrelated ones
const sounds = {
  'RrrrUUUUUUUUUUUUmph!': [['rump', 'rumph', 'harrumph', 'humph', 'room'], ['um', 'the', 'and', 'yes']],
  'Woof! Woof!': [['woo', 'wolf', 'woof', 'roof'], ['who', 'what', 'the', 'i']],
  'Achoo!': [['achoo', 'ah', 'choo', 'ouch'], ['chew', 'a', 'the']],
  'Zzzzz.': [['z', 'zee', 'zzz'], ['buzz', 'is', 'the']],
  'Bang! Crash!': [['bang', 'bank', 'crash', 'cash', 'boom'], ['the', 'i']],
}
for (const [line, [pass, fail]] of Object.entries(sounds)) {
  for (const h of pass) assert.ok(soundRead(line, h), `${line} passes on "${h}"`)
  for (const h of fail) assert.ok(!soundRead(line, h), `${line} fails on "${h}"`)
}
assert.ok(soundRead('Woof! Woof!', 'what was that woo'), 'one word in a longer final is enough')
assert.ok(!read('Woof! Woof!', 'woof'), 'ordinary matching stays strict: half a line')

// Effect pause points
assert.deepEqual(splitAtPause('The dog barked, then it ran away.', 'barked'), ['The dog barked,', 'then it ran away.'], 'comma')
assert.deepEqual(splitAtPause('Then the door went bang.', 'bang'), ['Then the door went bang.', ''], 'period at the end')
assert.deepEqual(splitAtPause('Splash... into the pond he went.', 'splash'), ['Splash...', 'into the pond he went.'], 'ellipsis')
assert.deepEqual(splitAtPause('Thunder rolled — and the rain came.', 'thunder'), ['Thunder rolled —', 'and the rain came.'], 'em dash')
assert.deepEqual(splitAtPause('"Woof!" said Max. He wagged.', 'woof'), ['"Woof!"', 'said Max. He wagged.'], 'quote after the mark')
assert.deepEqual(splitAtPause('The cat slept.', 'roar'), ['The cat slept.', ''], 'word missing')
console.log('ok')
