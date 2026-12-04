# Generates public/icons.svg (run: python3 tools/make-icons.py public/icons.svg): Runriket's own icon set (32x32, dark contour, warm palette).
import sys
OUT = '#21160d'
WOOD, WOOD_D, WOOD_L = '#a3692f', '#6e4219', '#e0b07a'
STONE, STONE_D, STONE_L = '#9aa0a6', '#6c7379', '#c3c8cd'
IRON, IRON_D, IRON_L = '#6f8296', '#44515f', '#a9bacb'
GOLD, GOLD_D = '#e0b43c', '#9c7a1c'
RED, RED_D = '#b8432f', '#7d2b1d'
BLUE = '#3f6fa8'
GREEN, GREEN_D = '#6c9a45', '#456b2a'
BONE = '#efe3c8'
DARK = '#3a2614'
SILVER = '#cfd6dd'

S = {}
def sym(id, body): S[id] = body

# --- Resources -----------------------------------------------------------------------------
sym('res-wood', f'''
<rect x="3" y="17" width="21" height="9" rx="4.5" fill="{WOOD}"/><circle cx="24" cy="21.5" r="4.5" fill="{WOOD_L}"/><circle cx="24" cy="21.5" r="1.6" fill="{WOOD}" stroke="none"/>
<rect x="7" y="7" width="20" height="9" rx="4.5" fill="{WOOD_D}"/><circle cx="27" cy="11.5" r="4.5" fill="{WOOD_L}"/><circle cx="27" cy="11.5" r="1.6" fill="{WOOD}" stroke="none"/>
<path d="M8 21 H17 M11 11 H19" fill="none" stroke="{WOOD_D}" stroke-width="1"/>''')
sym('res-stone', f'''
<path d="M3 27 L6 18 L13 15 L18 19 L17 27 Z" fill="{STONE}"/>
<path d="M14 27 L17 17 L24 14 L29 20 L28 27 Z" fill="{STONE_D}"/>
<path d="M8 17 L11 9 L18 7 L22 13 L17 17 L13 15 Z" fill="{STONE_L}"/>''')
sym('res-iron', f'''
<path d="M3 25 L7 18 H25 L29 25 Z" fill="{IRON_D}"/><path d="M7 18 L10 13 H22 L25 18 Z" fill="{IRON_L}"/>
<path d="M6 13 L9 8 H19 L21 11" fill="none" stroke="{IRON}" stroke-width="1.5"/><path d="M10 21.5 H22" stroke="{IRON_L}" stroke-width="1"/>''')
sym('res-food', f'''
<path d="M16 30 V10 M16 30 L10 12 M16 30 L22 12" fill="none" stroke="{GOLD_D}" stroke-width="1.6"/>
<g fill="{GOLD}" stroke="{GOLD_D}" stroke-width="1">
<ellipse cx="16" cy="6" rx="2.2" ry="3.6"/><ellipse cx="16" cy="12" rx="2.2" ry="3.2"/>
<ellipse cx="9.5" cy="8.5" rx="2.2" ry="3.6" transform="rotate(-20 9.5 8.5)"/><ellipse cx="11" cy="14.5" rx="2" ry="3" transform="rotate(-20 11 14.5)"/>
<ellipse cx="22.5" cy="8.5" rx="2.2" ry="3.6" transform="rotate(20 22.5 8.5)"/><ellipse cx="21" cy="14.5" rx="2" ry="3" transform="rotate(20 21 14.5)"/></g>
<rect x="12" y="20" width="8" height="3" rx="1" fill="{RED}"/>''')

# --- Buildings -----------------------------------------------------------------------------
sym('b-hall', f'''
<rect x="5" y="17" width="22" height="11" fill="{WOOD_L}"/>
<path d="M2 19 Q16 3 30 19 Z" fill="{WOOD_D}"/><path d="M16 9 L12 3 M16 9 L20 3" fill="none" stroke-width="1.8"/>
<path d="M14 28 V21 Q16 19 18 21 V28 Z" fill="{DARK}"/><path d="M8 20 V27 M24 20 V27" stroke="{WOOD}" stroke-width="1.2"/>''')
sym('b-lumber', f'''
<path d="M6 20 V27 Q15 30 24 27 V20" fill="{WOOD}"/><ellipse cx="15" cy="20" rx="9" ry="3" fill="{WOOD_L}"/>
<ellipse cx="15" cy="20" rx="4" ry="1.3" fill="none" stroke="{WOOD}" stroke-width="1"/>
<path d="M14 19 L24 5" stroke="{WOOD_D}" stroke-width="2.4"/><path d="M21 4 Q27 3 29 8 L24 9 Q23 6 21 4 Z" fill="{SILVER}"/>''')
sym('b-quarry', f'''
<path d="M3 28 L7 17 L15 14 L22 18 L27 16 L29 28 Z" fill="{STONE}"/><path d="M7 17 L15 14 L13 22 Z" fill="{STONE_L}"/>
<path d="M9 13 L22 4" stroke="{WOOD_D}" stroke-width="2.2"/><path d="M15 2 Q21 2 26 7 Q21 5 17 6 Z" fill="{IRON_L}"/>''')
sym('b-mine', f'''
<path d="M2 28 L8 12 L16 8 L24 12 L30 28 Z" fill="{STONE_D}"/>
<path d="M10 28 V18 Q16 12 22 18 V28 Z" fill="{DARK}"/>
<path d="M9 28 V17 M23 28 V17 M8 17 H24" fill="none" stroke="{WOOD}" stroke-width="2.2"/>
<path d="M13 28 L19 24 H23" fill="none" stroke="{IRON_L}" stroke-width="1.2"/>''')
sym('b-farm', f'''
<path d="M2 28 Q16 18 30 28 Z" fill="{GREEN}"/><path d="M8 27 Q16 22 24 27 M5 28 Q16 20 27 28" fill="none" stroke="{GREEN_D}" stroke-width="1"/>
<use href="#res-food" x="8" y="1" width="16" height="16"/>''')
sym('b-storehouse', f'''
<path d="M4 14 L16 5 L28 14 Z" fill="{RED_D}"/><rect x="6" y="14" width="20" height="14" fill="{RED}"/>
<rect x="11" y="17" width="10" height="11" fill="{WOOD_L}"/><path d="M11 17 L21 28 M21 17 L11 28" stroke="{WOOD}" stroke-width="1.4"/>''')
sym('b-cellar', f'''
<path d="M2 24 Q16 18 30 24 V29 H2 Z" fill="{GREEN_D}"/>
<path d="M7 23 L10 11 H22 L25 23 Z" fill="{WOOD}"/><path d="M12 11 L10.5 23 M16 11 V23 M20 11 L21.5 23" stroke="{WOOD_D}" stroke-width="1.2"/>
<circle cx="16" cy="17" r="2.2" fill="none" stroke="{IRON_D}" stroke-width="1.6"/>''')
sym('b-wall', f'''
<path d="M3 29 V10 L5.5 6 L8 10 V29 Z M9 29 V8 L11.5 4 L14 8 V29 Z M15 29 V10 L17.5 6 L20 10 V29 Z M21 29 V8 L23.5 4 L26 8 V29 Z" fill="{WOOD}"/>
<path d="M2 15 H29 M2 23 H29" stroke="{WOOD_D}" stroke-width="2"/>''')
sym('b-yard', f'''
<path d="M16 21 V30 M11 30 H21" stroke="{WOOD_D}" stroke-width="2.2"/>
<circle cx="16" cy="13" r="10" fill="{BONE}"/><circle cx="16" cy="13" r="6.5" fill="{RED}"/><circle cx="16" cy="13" r="3" fill="{BONE}"/>
<path d="M28 3 L17 12" stroke="{WOOD_D}" stroke-width="1.6"/><path d="M28 3 L25 3 M28 3 L28 6" stroke="{RED_D}" stroke-width="1.6"/>''')
sym('b-smithy', f'''
<path d="M4 15 H24 Q24 19 19 20 V24 H23 V28 H9 V24 H13 V20 Q7 19 4 15 Z" fill="{IRON_D}"/><path d="M24 15 H29 L24 18 Z" fill="{IRON_D}"/>
<path d="M14 12 L24 3" stroke="{WOOD}" stroke-width="2.2"/><rect x="5" y="7" width="10" height="6" rx="1" fill="{IRON_L}" transform="rotate(-42 10 10)"/>
<path d="M26 10 l1 -2 M28 12 l2 -1 M24 9 l0 -2" stroke="{GOLD}" stroke-width="1.4"/>''')
sym('b-stable', f'''
<path d="M8 28 L7 18 Q6 5 16 5 Q26 5 25 18 L24 28 H19 L20 18 Q20 11 16 11 Q12 11 12 18 L13 28 Z" fill="{IRON_L}"/>
<g fill="{IRON_D}" stroke="none"><circle cx="9.5" cy="13" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="9.8" cy="25" r="1"/><circle cx="22.5" cy="13" r="1"/><circle cx="23" cy="19" r="1"/><circle cx="22.2" cy="25" r="1"/></g>''')
sym('b-market', f'''
<path d="M16 5 V27 M10 28 H22 M5 9 H27" stroke="{WOOD_D}" stroke-width="2"/>
<path d="M5 9 L2 18 M5 9 L8 18 M27 9 L24 18 M27 9 L30 18" fill="none" stroke="{GOLD_D}" stroke-width="1"/>
<path d="M1 18 H9 Q5 23 1 18 Z M23 18 H31 Q27 23 23 18 Z" fill="{GOLD}"/><circle cx="16" cy="5" r="2" fill="{GOLD}"/>''')
sym('b-harbor', f'''
<path d="M2 25 Q8 29 16 29 Q24 29 30 25" fill="none" stroke="{BLUE}" stroke-width="1.6"/>
<path d="M3 19 Q4 26 16 26 Q28 26 29 19 Z" fill="{WOOD}"/><path d="M3 19 Q1 14 4 11 Q6 13 5 15" fill="none" stroke-width="1.8"/>
<path d="M29 19 Q31 15 28 12" fill="none" stroke-width="1.8"/>
<path d="M16 19 V3" stroke="{WOOD_D}" stroke-width="1.8"/><path d="M9 5 H23 V17 H9 Z" fill="{BONE}"/>
<path d="M12 5 V17 M16.5 5 V17 M20 5 V17" stroke="{RED}" stroke-width="2.2"/><path d="M9 5 H23 V17 H9 Z" fill="none"/>
<g fill="{GOLD}"><circle cx="8" cy="21.5" r="1.3"/><circle cx="12.5" cy="22" r="1.3"/><circle cx="17" cy="22" r="1.3"/><circle cx="21.5" cy="22" r="1.3"/></g>''')
sym('b-thing', f'''
<ellipse cx="16" cy="26" rx="14" ry="3.5" fill="{GREEN}"/>
<path d="M4 26 V14 Q4 11 6.5 11 Q9 11 9 14 V26 Z" fill="{STONE}"/><path d="M23 26 V14 Q23 11 25.5 11 Q28 11 28 14 V26 Z" fill="{STONE}"/>
<path d="M12 27 V8 Q12 4 16 4 Q20 4 20 8 V27 Z" fill="{STONE_L}"/><path d="M16 9 V20 M16 12 L13.5 10 M16 15 L18.5 13" fill="none" stroke="{RED_D}" stroke-width="1.4"/>''')

# --- Units ---------------------------------------------------------------------------------
sym('u-spear', f'''
<circle cx="13" cy="19" r="9" fill="{RED}"/><path d="M13 10 V28 M4 19 H22" stroke="{BONE}" stroke-width="1.4"/><circle cx="13" cy="19" r="2.4" fill="{IRON_L}"/>
<path d="M24 30 V9" stroke="{WOOD_D}" stroke-width="2"/><path d="M24 1 Q28 6 24 11 Q20 6 24 1 Z" fill="{SILVER}"/>''')
sym('u-axe', f'''
<path d="M10 30 L20 6" stroke="{WOOD_D}" stroke-width="2.4"/>
<path d="M17 6 Q22 2 28 4 Q29 10 26 18 Q23 13 18 13 Z" fill="{SILVER}"/><path d="M17.5 8 L20.5 9.5" stroke="{IRON_D}" stroke-width="1"/>''')
sym('u-archer', f'''
<path d="M9 3 Q25 16 9 29" fill="none" stroke="{WOOD}" stroke-width="2.6"/><path d="M9 3 Q25 16 9 29" fill="none" stroke="{WOOD_D}" stroke-width="0.8"/>
<path d="M9 3 V29" stroke="{BONE}" stroke-width="1"/>
<path d="M5 16 H28" stroke="{WOOD_D}" stroke-width="1.6"/><path d="M28 16 L24 13 V19 Z" fill="{SILVER}"/>
<path d="M5 16 L3 13 M5 16 L3 19 M7 16 L5 13 M7 16 L5 19" stroke="{RED}" stroke-width="1.2"/>''')
sym('u-scout', f'''
<path d="M3 17 Q10 7 18 10 L27 7 L24 12 Q30 14 29 17 L22 18 Q16 25 8 23 L4 27 L5 21 Z" fill="#525a78"/>
<circle cx="21" cy="13" r="1.6" fill="{GOLD}" stroke="none"/><path d="M12 15 Q15 19 19 17" fill="none" stroke="#8a93b4" stroke-width="1.2"/>''')
sym('u-rider', f'''
<path d="M8 29 Q7 20 11 15 L9 8 L13 10 L15 4 L18 9 Q26 10 28 18 Q29 22 26 23 Q23 23 21 20 L19 19 Q17 24 19 29 Z" fill="{WOOD}"/>
<path d="M15 4 L13 12 Q11 18 12 26" fill="none" stroke="{DARK}" stroke-width="2"/>
<circle cx="20" cy="13" r="1.2" fill="{OUT}" stroke="none"/><path d="M26 21 L27.5 19.5" stroke-width="1"/>''')
sym('u-berserker', f'''
<circle cx="8" cy="8" r="4" fill="{WOOD_D}"/><circle cx="24" cy="8" r="4" fill="{WOOD_D}"/>
<path d="M4 17 Q4 6 16 6 Q28 6 28 17 Q28 28 16 29 Q4 28 4 17 Z" fill="{WOOD}"/>
<ellipse cx="16" cy="21" rx="6" ry="5" fill="{WOOD_L}"/><path d="M13.5 18.5 H18.5 L16 21 Z" fill="{OUT}"/>
<path d="M10 14 L13 15 M22 14 L19 15" stroke-width="2"/><path d="M14 24.5 Q16 26 18 24.5" fill="none" stroke-width="1.2"/>''')
sym('u-settler', f'''
<path d="M4 18 H24 L22 24 H6 Z" fill="{WOOD}"/><path d="M24 18 L30 12" stroke="{WOOD_D}" stroke-width="2"/>
<path d="M8 18 Q8 9 13 9 Q15 6 17 9 Q22 9 21 18 Z" fill="{BONE}"/><path d="M12.5 10 Q14 12 15.5 10" fill="none" stroke="{RED}" stroke-width="1.4"/>
<circle cx="10" cy="25" r="4" fill="{WOOD_L}"/><circle cx="10" cy="25" r="1.2" fill="{WOOD_D}"/><path d="M10 21 V29 M6 25 H14" stroke-width="0.9"/>''')
sym('u-hero', f'''
<path d="M16 2 L19 6 V21 H13 V6 Z" fill="{SILVER}"/><path d="M16 5 V20" stroke="{IRON}" stroke-width="1"/>
<path d="M8 21 H24 Q24 24 21 23 H11 Q8 24 8 21 Z" fill="{GOLD}"/>
<rect x="14" y="23" width="4" height="5.5" fill="{WOOD_D}"/><circle cx="16" cy="30" r="1.8" fill="{GOLD}"/>''')
sym('u-jarl', f'''
<path d="M5 24 L4 10 L10 16 L16 6 L22 16 L28 10 L27 24 Z" fill="{GOLD}"/>
<rect x="4" y="23" width="24" height="5" rx="1" fill="{GOLD_D}"/>
<g stroke="none"><circle cx="10" cy="25.5" r="1.4" fill="{RED}"/><circle cx="16" cy="25.5" r="1.4" fill="{BLUE}"/><circle cx="22" cy="25.5" r="1.4" fill="{RED}"/></g>
<circle cx="16" cy="6" r="1.8" fill="{BONE}"/><circle cx="4" cy="10" r="1.5" fill="{BONE}"/><circle cx="28" cy="10" r="1.5" fill="{BONE}"/>''')

# --- Equipment -----------------------------------------------------------------------------
sym('i-weapon', '<use href="#u-hero"/>')
sym('i-armor', f'''
<path d="M10 4 L4 8 L3 17 L7 18 L8 12 V29 H24 V12 L25 18 L29 17 L28 8 L22 4 Q16 8 10 4 Z" fill="{IRON_L}"/>
<g fill="none" stroke="{IRON_D}" stroke-width="0.9"><path d="M9 14 Q11 16 13 14 Q15 16 17 14 Q19 16 21 14 Q23 16 23 14"/><path d="M9 18 Q11 20 13 18 Q15 20 17 18 Q19 20 21 18 Q23 20 23 18"/><path d="M9 22 Q11 24 13 22 Q15 24 17 22 Q19 24 21 22 Q23 24 23 22"/></g>
<path d="M8 26 H24" stroke="{WOOD_D}" stroke-width="2"/>''')
sym('i-banner', f'''
<path d="M7 30 V2" stroke="{WOOD_D}" stroke-width="2.2"/>
<path d="M8 4 H27 Q24 11 27 18 H8 Z" fill="{RED}"/><path d="M8 18 Q14 24 19 18" fill="{RED_D}"/>
<path d="M13 13 Q15 8 19 9 L22 8 L21 10 Q23 12 21 14 L16 14 Z" fill="{OUT}" stroke="none"/>''')
sym('i-amulet', f'''
<path d="M9 2 Q16 12 23 2" fill="none" stroke="{WOOD_D}" stroke-width="1.4"/>
<path d="M14 9 H18 V13 H25 V20 H18 V29 H14 V20 H7 V13 H14 Z" fill="{SILVER}"/><path d="M16 15 L18 17 L16 19 L14 17 Z" fill="{BLUE}"/>''')

# --- Stats and markers ---------------------------------------------------------------------
sym('s-atk', f'''
<path d="M5 27 L23 6 M27 27 L9 6" stroke="{SILVER}" stroke-width="3"/><path d="M5 27 L23 6 M27 27 L9 6" stroke="{IRON}" stroke-width="0.8"/>
<path d="M4 22 L10 28 M28 22 L22 28" stroke="{GOLD}" stroke-width="2.4"/>''')
sym('s-def', f'''
<circle cx="16" cy="16" r="13" fill="{BLUE}"/><path d="M16 3 V29 M3 16 H29" stroke="{BONE}" stroke-width="1.8"/>
<circle cx="16" cy="16" r="13" fill="none" stroke="{IRON_D}" stroke-width="1.6"/><circle cx="16" cy="16" r="4" fill="{SILVER}"/>''')
sym('s-speed', f'''
<path d="M10 4 H18 V18 L27 22 V28 H8 Z" fill="{WOOD}"/><path d="M8 25 H27" stroke-width="1"/>
<path d="M2 12 H7 M1 17 H7 M3 22 H7" stroke="{BONE}" stroke-width="1.8"/>''')
sym('s-carry', f'''
<path d="M12 8 Q6 14 6 21 Q6 29 16 29 Q26 29 26 21 Q26 14 20 8 Z" fill="{WOOD_L}"/>
<path d="M11 6 Q16 9 21 6 L20 9 H12 Z" fill="{WOOD}"/><path d="M11 9 H21" stroke="{RED}" stroke-width="2"/>
<path d="M12 20 Q16 23 20 20" fill="none" stroke="{WOOD}" stroke-width="1.2"/>''')
sym('s-time', f'''
<path d="M7 3 H25 M7 29 H25" stroke="{WOOD_D}" stroke-width="2.4"/>
<path d="M9 4 Q9 12 16 16 Q9 20 9 28 H23 Q23 20 16 16 Q23 12 23 4 Z" fill="{BONE}"/>
<path d="M12 10 H20 Q19 13 16 15 Q13 13 12 10 Z M11 27 Q12 22 16 21 Q20 22 21 27 Z" fill="{GOLD}" stroke="none"/>''')
sym('s-glory', f'''
<path d="M4 6 Q14 6 21 13 Q27 19 28 27 L22 28 Q22 21 17 17 Q11 12 4 12 Z" fill="{BONE}"/>
<path d="M4 6 Q2 9 4 12" fill="none" stroke="{GOLD_D}" stroke-width="2"/>
<path d="M13 8.5 L11 14 M20 13 L16 17.5" stroke="{GOLD}" stroke-width="2.4"/><path d="M28 27 L22 28" stroke="{GOLD}" stroke-width="2.4"/>''')
sym('s-rune', f'''
<ellipse cx="16" cy="28" rx="11" ry="2.5" fill="{GREEN_D}"/>
<path d="M8 28 V11 Q8 3 16 3 Q24 3 24 11 V28 Z" fill="{STONE}"/><path d="M10 26 V11 Q10 5 16 5" fill="none" stroke="{STONE_L}" stroke-width="1.4"/>
<path d="M16 9 L12 14 L16 19 L20 14 Z M12 14 L16 19 M16 19 L12 24 M16 19 L20 24" fill="none" stroke="{RED}" stroke-width="1.8"/>''')
sym('s-scroll', f'''
<path d="M8 6 H24 V26 H8 Z" fill="{BONE}"/><ellipse cx="16" cy="6" rx="9" ry="2.5" fill="{WOOD_L}"/><ellipse cx="16" cy="26" rx="9" ry="2.5" fill="{WOOD_L}"/>
<path d="M11 12 H21 M11 16 H21 M11 20 H18" stroke="{WOOD}" stroke-width="1.2"/>''')
sym('s-letter', f'''
<rect x="3" y="8" width="26" height="17" rx="1.5" fill="{BONE}"/><path d="M3 9 L16 19 L29 9" fill="none" stroke="{WOOD}" stroke-width="1.4"/>
<circle cx="16" cy="19" r="3.2" fill="{RED}"/>''')
sym('s-pact', f'''
<circle cx="12" cy="16" r="7.5" fill="none" stroke="{GOLD}" stroke-width="3.4"/><circle cx="20" cy="16" r="7.5" fill="none" stroke="{SILVER}" stroke-width="3.4"/>
<path d="M18.2 9 A7.5 7.5 0 0 1 18.2 23" fill="none" stroke="{GOLD}" stroke-width="3.4"/>''')
sym('s-war', f'''
<path d="M7 28 L22 7 M25 28 L10 7" stroke="{WOOD_D}" stroke-width="2.2"/>
<path d="M20 7 Q23 2 28 4 Q28 10 25 12 Q24 9 20 9 Z M12 7 Q9 2 4 4 Q4 10 7 12 Q8 9 12 9 Z" fill="{SILVER}"/>
<circle cx="16" cy="18" r="3.2" fill="{RED}"/>''')
sym('s-bell', f'''
<path d="M6 23 Q9 20 9 13 Q9 6 16 6 Q23 6 23 13 Q23 20 26 23 Z" fill="{GOLD}"/><circle cx="16" cy="26" r="2.5" fill="{GOLD_D}"/><path d="M16 3 V6" stroke-width="2"/>''')
sym('s-bell-off', f'''
<path d="M6 23 Q9 20 9 13 Q9 6 16 6 Q23 6 23 13 Q23 20 26 23 Z" fill="{STONE_D}"/><circle cx="16" cy="26" r="2.5" fill="{STONE_D}"/><path d="M16 3 V6" stroke-width="2"/>
<path d="M4 4 L28 28" stroke="{RED}" stroke-width="2.6"/>''')
sym('s-compass', f'''
<circle cx="16" cy="16" r="13" fill="{BONE}"/><circle cx="16" cy="16" r="10" fill="none" stroke="{WOOD_L}" stroke-width="1"/>
<path d="M16 4 L19 16 L16 28 L13 16 Z" fill="{RED}"/><path d="M16 16 L19 16 L16 28 L13 16 Z" fill="{STONE_D}"/><circle cx="16" cy="16" r="1.6" fill="{GOLD}"/>''')
sym('s-pack', f'''
<path d="M7 12 Q7 7 16 7 Q25 7 25 12 V27 Q25 29 23 29 H9 Q7 29 7 27 Z" fill="{WOOD}"/>
<path d="M11 7 Q11 2 16 2 Q21 2 21 7" fill="none" stroke="{WOOD_D}" stroke-width="2"/>
<path d="M7 14 Q16 19 25 14 V18 Q16 23 7 18 Z" fill="{WOOD_D}"/><rect x="14" y="16" width="4" height="4" fill="{GOLD}"/>''')
sym('s-trophy', f'''
<path d="M9 4 H23 V11 Q23 19 16 19 Q9 19 9 11 Z" fill="{GOLD}"/><path d="M9 7 H5 Q4 14 10 14 M23 7 H27 Q28 14 22 14" fill="none" stroke-width="1.8"/>
<path d="M14 19 H18 V24 H14 Z" fill="{GOLD_D}"/><rect x="9" y="24" width="14" height="4" rx="1" fill="{WOOD_D}"/>''')
sym('s-threat', f'''<use href="#s-atk"/><circle cx="25" cy="7" r="5.5" fill="{RED}"/><path d="M25 4 V8" stroke="{BONE}" stroke-width="1.8"/><circle cx="25" cy="10.2" r="0.9" fill="{BONE}" stroke="none"/>''')

# --- Map markers ---------------------------------------------------------------------------
def hall(roof, wall, flag=None):
    f = f'<path d="M16 6 V1" stroke-width="1.4"/><path d="M16 1 H22 L20 2.6 L22 4.2 H16 Z" fill="{flag}"/>' if flag else ''
    return f'''{f}<rect x="4" y="15" width="24" height="12" fill="{wall}"/><path d="M1 17 Q16 2 31 17 Z" fill="{roof}"/>
<path d="M14 27 V20 Q16 18 18 20 V27 Z" fill="{DARK}"/><path d="M7 19 V26 M25 19 V26" stroke="{WOOD_D}" stroke-width="1"/>'''
def house(roof, wall):
    return f'''<rect x="7" y="16" width="18" height="11" fill="{wall}"/><path d="M4 17 L16 6 L28 17 Z" fill="{roof}"/>
<rect x="14" y="20" width="4" height="7" fill="{DARK}"/>'''
sym('m-own-capital', hall(GOLD, WOOD_L, GOLD))
sym('m-own', house(GOLD, WOOD_L))
sym('m-capital', hall(RED_D, '#c9b79a', RED))
sym('m-village', house(RED_D, '#c9b79a'))
sym('m-camp', f'''<path d="M2 28 L16 5 L30 28 Z" fill="#8c7a5b"/><path d="M16 5 L11 28 H21 Z" fill="{DARK}"/>
<path d="M16 5 L13 1 M16 5 L19 1" stroke-width="1.6"/><path d="M5 28 H27" stroke-width="1.4"/><path d="M8 18 L11 20 M24 18 L21 20" stroke="{RED}" stroke-width="1.6"/>''')
sym('m-stone', '<use href="#s-rune"/>')

out = ['<svg xmlns="http://www.w3.org/2000/svg">',
       '<!-- Runriket icon set: drawn for this game. 32x32 symbols; reference as /icons.svg#id. -->']
for k, body in S.items():
    out.append(f'<symbol id="{k}" viewBox="0 0 32 32"><g stroke="{OUT}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">{" ".join(l.strip() for l in body.strip().splitlines())}</g></symbol>')
out.append('</svg>')
open(sys.argv[1], 'w').write('\n'.join(out) + '\n')
print(len(S), 'symbols')
