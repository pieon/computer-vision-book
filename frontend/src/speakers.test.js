import { expect, test } from 'vitest'
import { speakersOf } from './speakers.js'

const names = ['Narrator', 'Bram', 'Papa', 'Mama', 'Andy', 'Mrs. Mallard', 'Frog and Toad']

test('a duet of known characters splits, in any case and with &, +, commas', () => {
  expect(speakersOf('Bram and Papa', names)).toEqual(['Bram', 'Papa'])
  expect(speakersOf('papa & Bram', names)).toEqual(['Papa', 'Bram'])
  expect(speakersOf('Bram + Papa.', names)).toEqual(['Bram', 'Papa'])
  expect(speakersOf('Bram, Papa, and Mama', names)).toEqual(['Bram', 'Papa', 'Mama'])
  expect(speakersOf('Bram AND bram', names)).toEqual(['Bram'])
})

test('a known character with an unnamed-elsewhere one splits too', () => {
  expect(speakersOf('Bram and Principal', names)).toEqual(['Bram', 'Principal'])
  expect(speakersOf('Principal, Bram and Teacher', names)).toEqual(['Principal', 'Bram', 'Teacher'])
})

test('anything else stays one speaker', () => {
  expect(speakersOf('Mr. and Mrs. Mallard', names)).toEqual(['Mr. and Mrs. Mallard'])
  expect(speakersOf('Bram and his dad', names)).toEqual(['Bram and his dad'])
  expect(speakersOf('Frog and Toad', names)).toEqual(['Frog and Toad']) // one character in that book
  expect(speakersOf('Everyone', names)).toEqual(['Everyone'])
})

test('"and" splits only as a whole word', () => {
  expect(speakersOf('Andy', names)).toEqual(['Andy'])
  expect(speakersOf('Sandy and Bram', names)).toEqual(['Sandy', 'Bram'])
})
