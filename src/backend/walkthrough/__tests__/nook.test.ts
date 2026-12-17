// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  nookImage,
  nookTitles,
  parseNook,
  parseNookPosts,
  type NookWpPost
} from '../nook'

const FIXTURES_DIR = join(__dirname, 'fixtures')

describe('backend/walkthrough/nook', () => {
  const searchPosts = JSON.parse(
    readFileSync(join(FIXTURES_DIR, 'nook-search.json'), 'utf8')
  ) as NookWpPost[]
  const harukuruHtml = readFileSync(
    join(FIXTURES_DIR, 'nook-harukuru-excerpt.html'),
    'utf8'
  )

  describe('parseNookPosts & nookTitles', () => {
    it('keeps only Walkthrough & Guide posts and cleans titles', () => {
      const entries = parseNookPosts(searchPosts)

      expect(entries).toEqual([
        {
          source: 'nookgaming',
          title: 'Sakura no Uta -To Dance Over the Cherry Blossoms',
          url: 'https://www.nookgaming.com/sakura-no-uta-to-dance-over-the-cherry-blossoms-walkthrough-guide/'
        },
        {
          source: 'nookgaming',
          title: 'Harukuru. – Spring has come true?',
          url: 'https://www.nookgaming.com/harukuru-spring-has-come-true-walkthrough-guide/'
        },
        {
          source: 'nookgaming',
          title: 'Dekinai Watashi ga, Kurikaesu',
          url: 'https://www.nookgaming.com/dekinai-watashi-ga-kurikaesu-walkthrough-guide/'
        }
      ])
    })

    it('extracts alternate title after pipe in Nook post titles', () => {
      expect(
        nookTitles(
          'Sabbat of the Witch – Walkthrough &#038; Guide | Sanoba Witch'
        )
      ).toEqual(['Sabbat of the Witch', 'Sanoba Witch'])
    })
  })

  describe('parseNook', () => {
    it('parses routes, choices, saves, notes, route images, and stops before review card', () => {
      const routes = parseNook(harukuruHtml)

      expect(routes.map((route) => route.name)).toEqual([
        'Harem and Harumi Route',
        'Harumi Bad End',
        'Deja Vu Route',
        'True Route'
      ])

      expect(routes[0].image).toBe(
        'https://nookgaming.com/wp-content/uploads/2026/12/harukuru.-spring-has-come-true-image-for-walkthrough-and-guide-1.webp'
      )
      expect(routes[0].steps[0]).toEqual({
        kind: 'choice',
        text: 'Don’t go out* / Go out (Choose Either)',
        hint: '',
        image: '',
        spoiler: false
      })
      expect(routes[0].steps[2]).toEqual({
        kind: 'save',
        text: '[Save 01 – Make this save immediately after the previous choice]',
        hint: '',
        image: '',
        spoiler: false
      })
      // "Choose:" prompt should be skipped
      expect(routes[0].steps.some((step) => step.text === 'Choose:')).toBe(
        false
      )

      // Deja Vu route retains notes before choices
      expect(routes[2].steps[0]).toEqual({
        kind: 'note',
        text: 'Complete the Harem and Harumi Route first',
        hint: '',
        image: '',
        spoiler: false
      })
      expect(routes[2].steps[2].kind).toBe('save')
      expect(routes[2].steps[3]).toEqual({
        kind: 'choice',
        text: 'Pull your hand back.',
        hint: '',
        image: '',
        spoiler: false
      })

      // Review card section after data-nook-review-card is ignored
      expect(routes.some((route) => route.name === 'Review Score')).toBe(false)
    })

    it('validates nook image URLs and rejects external or path-traversal URLs', () => {
      expect(
        nookImage(
          '<img src="https://nookgaming.com/wp-content/uploads/2023/04/Intro.jpg">'
        )
      ).toBe('https://nookgaming.com/wp-content/uploads/2023/04/Intro.jpg')
      expect(
        nookImage('<img src="https://evil.example/wp-content/uploads/a.jpg">')
      ).toBeNull()
      expect(
        nookImage(
          '<img src="https://www.nookgaming.com/wp-content/uploads/a/../b.jpg">'
        )
      ).toBeNull()
    })
  })
})
