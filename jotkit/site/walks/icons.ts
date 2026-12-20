import { icon } from '../icons'

// Small decorative illustrations for the trail guide. Each mask follows the
// text color. All the information remains in the Jot labels without these.
const marks = {
  route: 'M6 17h11a3.5 3.5 0 0 0 0-7H8a2 2 0 1 1 0-4h7M8 17a3 3 0 1 1-6 0a3 3 0 0 1 6 0ZM21 6a3 3 0 1 1-6 0a3 3 0 0 1 6 0Z',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  hills:'m2 18 7-12 5 9 3-5 5 8H2Zm5-8 2 2 2-2',
  pack:'M5 19V9a7 5 0 0 1 14 0v10q0 2-2 2H7q-2 0-2-2ZM9 5a3 3 0 0 1 6 0M8 21v-6q0-2 2-2h4q2 0 2 2v6M5 13H3v5h2m14-5h2v5h-2M11 9h2',
  transit:'M5 17V6q0-3 3-3h8q3 0 3 3v11q0 2-2 2H7q-2 0-2-2Zm0-10h14M5 13h14M8 16h1m6 0h1M7 20v1m10-1v1',
  pin:'M19.5 10c0 5.4-7.5 11.5-7.5 11.5S4.5 15.4 4.5 10a7.5 7.5 0 1 1 15 0ZM15 10a3 3 0 1 1-6 0a3 3 0 0 1 6 0Z',
  paw:'M12 12c-3 0-7 4.5-6 7 1 3 4 .5 6 .5s5 2.5 6-.5c1-2.5-3-7-6-7ZM6 11c0 3-4 2-4-1s4-2 4 1Zm16-1c0 3-4 4-4 1s4-4 4-1ZM10 6c0 4-4 3-4-1s4-3 4 1Zm8-1c0 4-4 5-4 1s4-5 4-1Z',
  private:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3',
  friends:'M13.5 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20a7.5 6 0 0 1 15 0M17 4a4 4 0 0 1 0 8m2 3q3 1 3 5',
  public:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0Zm-19 0h19M12 2.5q-8 9.5 0 19 8-9.5 0-19Z',
  check:'m4.8 12.2 4.8 4.6 9.6-10',
  share:'M15.5 7.5 9 11m0 2 6.5 3.5M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM21 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  filter:'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm6 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  remove:'M18 12v9l-6.5-4.5L5 21V5q0-2 2-2h5m3 0 6 6m0-6-6 6',
  restore:'M4 4v6h6M4 10a8.5 8.5 0 1 1 .5 6',
  plus:'M5 12h14M12 5v14',
  drop:'M12 3v12l-5-5m10 0-5 5M4 14v4q0 2 2 2h12q2 0 2-2v-4',
}

export const walkIcons = '.demo{' + Object.entries(marks)
  .map(([key,path]) => '--walk-' + key + ':' + icon(path)).join(';') + '}'
