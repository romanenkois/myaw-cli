export const colors = {
  text: '#e6e6e6',
  textDim: '#a8a8a8',
  border: '#5e6163',

  primary: '#18ccb7',
  accent: '#f5a623',

  success: '#2fd463',
  warning: '#ffb300',
  danger: '#e5484d',

  bg: '#1b1e21',
  bgInverse: '#d8e2ed',
} as const;

export type ColorToken = (typeof colors)[keyof typeof colors];
