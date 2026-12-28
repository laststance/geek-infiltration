import {
  AppBar,
  Box,
  Container,
  IconButton,
  Toolbar,
  Typography,
} from '@mui/material'

import useOffSetTop from '../hooks/useOffSetTop'

import { HEADER_SCROLL_BLUR_PX, SOURCE_CODE_URL } from './config'
import Iconify from './Iconify'
import BrandMark from './sections/BrandMark'
import {
  LANDING,
  LANDING_FONT_SANS,
  LANDING_MAX_WIDTH_PX,
} from './sections/tokens'

/**
 * Sticky landing header: brand mark + `GEEK INFILTRATION` wordmark on the left, an
 * Octocat link to the source code on the right. Login stays in the hero and the closing
 * CTA, so the first view shows one login button. Transparent over the hero, gaining a
 * blur + hairline border once the visitor scrolls. Marks the page `<header>` landmark.
 * @returns The public landing header.
 * @example <MainHeader />
 */
export default function MainHeader() {
  // True once scrolled past the threshold — toggles the frosted header treatment.
  const isScrolled = useOffSetTop(HEADER_SCROLL_BLUR_PX)

  return (
    <AppBar
      component="header"
      position="sticky"
      elevation={0}
      sx={{
        bgcolor: isScrolled ? 'rgba(13, 17, 23, 0.82)' : 'transparent',
        backdropFilter: isScrolled ? 'blur(10px)' : 'none',
        borderBottom: `1px solid ${isScrolled ? LANDING.border : 'transparent'}`,
        boxShadow: 'none',
        transition: 'background-color .2s ease, border-color .2s ease',
      }}
    >
      <Container maxWidth={false} sx={{ maxWidth: LANDING_MAX_WIDTH_PX }}>
        <Toolbar
          disableGutters
          sx={{
            height: { xs: 64, md: 72 },
            justifyContent: 'space-between',
            gap: 2,
          }}
        >
          {/* Brand: mark + wordmark */}
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1.25,
              minWidth: 0,
            }}
          >
            <BrandMark size={32} />
            <Box
              sx={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 0.75,
                fontFamily: LANDING_FONT_SANS,
                whiteSpace: 'nowrap',
              }}
            >
              <Typography
                component="span"
                sx={{
                  color: LANDING.text,
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                  fontSize: { xs: '0.95rem', md: '1.05rem' },
                }}
              >
                GEEK
              </Typography>
              <Typography
                component="span"
                sx={{
                  color: LANDING.textMuted,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  fontSize: { xs: '0.95rem', md: '1.05rem' },
                  display: { xs: 'none', sm: 'inline' },
                }}
              >
                INFILTRATION
              </Typography>
            </Box>
          </Box>

          <IconButton
            component="a"
            href={SOURCE_CODE_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Source code on GitHub"
            disableRipple
            sx={{
              // Cancels the button padding so the icon itself meets the right content edge.
              mr: -1,
              color: LANDING.textSubtle,
              transition: 'color .18s ease, box-shadow .18s ease',
              '&:hover': { color: LANDING.text },
              // Same keyboard focus halo as the login button.
              '&:focus-visible': {
                boxShadow: `0 0 0 3px ${LANDING.greenFocusRing}`,
              },
            }}
          >
            <Iconify
              icon="octicon:mark-github-16"
              sx={{ width: 24, height: 24 }}
            />
          </IconButton>
        </Toolbar>
      </Container>
    </AppBar>
  )
}
