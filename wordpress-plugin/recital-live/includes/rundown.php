<?php
/**
 * The printed show rundown: a cover with the running order, then one page for each number, laid out the same way
 * every time (cues always in the same place), in big, high-contrast type for reading backstage in the dark.
 * A number never runs onto a second page: a page with many cues makes its type smaller until it fits.
 *
 * @package RecitalLive
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Link to the printable rundown of a show.
 *
 * @param int $post_id Show ID.
 * @return string
 */
function recital_live_rundown_url( $post_id ) {
	return admin_url( 'admin-post.php' ) . '?action=recital_live_rundown&show=' . (int) $post_id . '&_wpnonce=' . rawurlencode( wp_create_nonce( 'recital_live_rundown_' . (int) $post_id ) );
}

add_action(
	'admin_post_recital_live_rundown',
	function () {
		$id = isset( $_GET['show'] ) ? absint( $_GET['show'] ) : 0;
		if ( ! $id || ! current_user_can( 'edit_post', $id ) || ! wp_verify_nonce( isset( $_GET['_wpnonce'] ) ? sanitize_text_field( wp_unslash( $_GET['_wpnonce'] ) ) : '', 'recital_live_rundown_' . $id ) ) {
			wp_die( esc_html__( 'You are not allowed to print this rundown.', 'recital-live' ), '', array( 'response' => 403 ) );
		}
		nocache_headers();
		header( 'Content-Type: text/html; charset=utf-8' );
		echo recital_live_rundown_html( $id ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- built from escaped parts.
		exit;
	}
);

/**
 * Minutes:seconds.
 *
 * @param float $sec Seconds.
 * @return string
 */
function recital_live_rundown_mmss( $sec ) {
	$sec = max( 0, (int) round( (float) $sec ) );
	return floor( $sec / 60 ) . ':' . str_pad( (string) ( $sec % 60 ), 2, '0', STR_PAD_LEFT );
}

/**
 * A cue's time as typed in the editor: minutes:seconds, with tenths when it has them (1:05.5).
 *
 * @param float $sec Seconds into the song.
 * @return string
 */
function recital_live_rundown_cue_time( $sec ) {
	$t = max( 0, round( (float) $sec, 1 ) );
	$m = (int) floor( $t / 60 );
	$r = $t - 60 * $m;
	$w = (int) floor( $r );
	$d = (int) round( ( $r - $w ) * 10 );
	return $m . ':' . str_pad( (string) $w, 2, '0', STR_PAD_LEFT ) . ( $d ? '.' . $d : '' );
}

/**
 * A clock time ("7:12 PM") from minutes after midnight.
 *
 * @param float $min Minutes after midnight.
 * @return string
 */
function recital_live_rundown_clock( $min ) {
	$m = ( (int) round( $min ) ) % 1440;
	$h = (int) floor( $m / 60 );
	return ( ( $h % 12 ) ? $h % 12 : 12 ) . ':' . str_pad( (string) ( $m % 60 ), 2, '0', STR_PAD_LEFT ) . ( $h < 12 ? ' AM' : ' PM' );
}

/**
 * Everything the rundown shows, worked out: numbers, lengths, estimated start times, what comes next.
 *
 * @param int $post_id Show ID.
 * @return array
 */
function recital_live_rundown_data( $post_id ) {
	$post  = get_post( $post_id );
	$pl    = recital_live_pl_draft( $post_id );
	$show  = isset( $pl['show'] ) ? $pl['show'] : array();
	$start = null;
	if ( ! empty( $show['time'] ) && preg_match( '/^(\d\d):(\d\d)$/', $show['time'], $m ) ) {
		$start = (int) $m[1] * 60 + (int) $m[2];
	}
	$pages = array();
	$n     = 0;
	$at    = 0.0; // seconds into the show
	$prev  = null;
	foreach ( $pl['items'] as $it ) {
		if ( 'break' === $it['kind'] ) {
			if ( ! $pages ) {
				continue; // an intermission before anything has played isn't one
			}
			$pages[] = array(
				'kind'    => 'break',
				'minutes' => (int) $it['minutes'],
				'message' => (string) $it['message'],
				'at'      => $at,
			);
			$at     += 60 * (int) $it['minutes'];
			$prev    = null;
			continue;
		}
		if ( empty( $it['enabled'] ) ) {
			continue; // taken out of the show
		}
		$n++;
		$info = $it['file'] ? recital_live_pl_file_info( $it['file'] ) : null;
		$len  = $info && $info['length'] ? (float) $info['length'] : 0.0;
		if ( $prev && 'crossfade' === $prev['transition'] ) {
			$at -= min( (float) $prev['xfade'], $len / 2 );
		}
		$cues = array_values( $it['cues'] );
		usort(
			$cues,
			function ( $a, $b ) {
				return $a['t'] <=> $b['t'];
			}
		);
		$pages[] = array(
			'kind'       => 'track',
			'num'        => $n,
			'title'      => '' !== $it['title'] ? $it['title'] : __( 'Untitled song', 'recital-live' ),
			'dance'      => (string) $it['dance'],
			'class'      => (string) $it['class'],
			'notes'      => (string) $it['notes'],
			'props'      => array_values( array_filter( (array) $it['props'], 'strlen' ) ),
			'cues'       => $cues,
			'transition' => (string) $it['transition'],
			'xfade'      => (float) $it['xfade'],
			'file'       => $info ? $info['name'] : '',
			'missing'    => ! $info || ! empty( $info['missing'] ),
			'len'        => $len,
			'at'         => $at,
			'starts'     => ! $prev ? 'go' : ( 'stop' === $prev['transition'] ? 'go' : ( 'crossfade' === $prev['transition'] ? 'xfade' : 'straight' ) ),
			'prev_xfade' => $prev ? (float) $prev['xfade'] : 0,
		);
		$at  += $len;
		$prev = $it;
	}
	// what comes after each page
	$count = count( $pages );
	for ( $i = 0; $i < $count; $i++ ) {
		$pages[ $i ]['next'] = $i + 1 < $count ? $pages[ $i + 1 ] : null;
	}
	return array(
		'title'   => $post ? $post->post_title : '',
		'show'    => $show,
		'start'   => $start,
		'pages'   => $pages,
		'total'   => $at,
		'tracks'  => $n,
		'dirty'   => recital_live_pl_dirty( $post_id ),
		'rev'     => recital_live_pl_rev( $post_id ),
		'printed' => gmdate( 'Y-m-d H:i' ),
	);
}

/**
 * The rundown page: a whole HTML document, ready to print.
 *
 * @param int $post_id Show ID.
 * @return string
 */
function recital_live_rundown_html( $post_id ) {
	$d     = recital_live_rundown_data( $post_id );
	$e     = 'esc_html';
	$when  = function ( $sec ) use ( $d ) {
		return null === $d['start'] ? '+' . recital_live_rundown_mmss( $sec ) : recital_live_rundown_clock( $d['start'] + $sec / 60 );
	};
	$types = array(
		'light' => array( 'LX', 'Light' ),
		'spot'  => array( 'SPOT', 'Spot' ),
		'sound' => array( 'SND', 'Sound' ),
		'stage' => array( 'STG', 'Stage' ),
		'prop'  => array( 'PROP', 'Prop' ),
		'note'  => array( 'NOTE', 'Note' ),
	);
	$name  = function ( $p ) use ( $e ) {
		if ( ! $p ) {
			return '';
		}
		if ( 'break' === $p['kind'] ) {
			return $e( sprintf( __( 'Intermission (%d min)', 'recital-live' ), $p['minutes'] ) );
		}
		return '<b>#' . (int) $p['num'] . '</b> ' . $e( $p['title'] ) . ( '' !== $p['dance'] ? ' <span class="nd">· ' . $e( $p['dance'] ) . '</span>' : '' );
	};
	$date  = '';
	if ( ! empty( $d['show']['date'] ) ) {
		$ts   = strtotime( $d['show']['date'] . ' 12:00' );
		$date = $ts ? gmdate( 'l j F Y', $ts ) : $d['show']['date'];
	}
	$meta = array_filter(
		array(
			$date,
			null !== $d['start'] ? sprintf( __( 'Show %s', 'recital-live' ), recital_live_rundown_clock( $d['start'] ) ) : '',
			! empty( $d['show']['doors'] ) && preg_match( '/^(\d\d):(\d\d)$/', $d['show']['doors'], $dm ) ? sprintf( __( 'Doors %s', 'recital-live' ), recital_live_rundown_clock( (int) $dm[1] * 60 + (int) $dm[2] ) ) : '',
			isset( $d['show']['venue'] ) ? $d['show']['venue'] : '',
		)
	);
	$total_pages = 1 + count( $d['pages'] );
	$foot        = function ( $page ) use ( $d, $e, $total_pages ) {
		return '<div class="foot"><span>' . $e( $d['title'] ) . '</span><span>' . sprintf( esc_html__( 'Page %1$d of %2$d', 'recital-live' ), $page, $total_pages ) . '</span></div>';
	};

	ob_start();
	?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><?php echo $e( sprintf( __( 'Rundown: %s', 'recital-live' ), $d['title'] ) ); ?></title>
<style>
	@page { size: letter; margin: 0.45in; }
	:root { --s: 1; }
	* { box-sizing: border-box; }
	html, body { margin: 0; background: #fff; color: #000; }
	body { font-family: "Atkinson Hyperlegible", "Segoe UI", Arial, Helvetica, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
	.bar { position: sticky; top: 0; z-index: 2; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; padding: 10px 16px; background: #1d2327; color: #fff; font-size: 14px; }
	.bar button { font: inherit; font-weight: 700; padding: 8px 18px; border: 0; border-radius: 4px; background: #fff; color: #000; cursor: pointer; }
	.bar label { display: inline-flex; gap: 6px; align-items: center; }
	.bar .warn { background: #fcd34d; color: #000; padding: 3px 8px; border-radius: 3px; font-weight: 700; }
	.sheet { width: 7.6in; height: 10.1in; margin: 18px auto; padding: 0; background: #fff; box-shadow: 0 2px 12px rgba(0,0,0,.25); position: relative; overflow: hidden; display: flex; flex-direction: column; }
	.a4 .sheet { width: 7.37in; height: 10.75in; }
	.fit { flex: 1; display: flex; flex-direction: column; font-size: calc(17px * var(--s)); min-height: 0; }
	.foot { display: flex; justify-content: space-between; border-top: 2px solid #000; padding-top: 4px; font-size: 12px; font-weight: 700; }

	/* a number's page: the same places every time */
	.head { display: grid; grid-template-columns: auto 1fr auto; gap: 14px; align-items: stretch; border-bottom: 5px solid #000; padding-bottom: 10px; }
	.num { background: #000; color: #fff; font-weight: 900; font-size: 64px; line-height: 1; padding: 10px 16px; border-radius: 8px; min-width: 1.6em; text-align: center; display: flex; align-items: center; justify-content: center; }
	.ttl { min-width: 0; align-self: center; }
	.ttl h1 { margin: 0; font-size: 34px; line-height: 1.08; font-weight: 900; overflow-wrap: anywhere; }
	.ttl .dc { margin-top: 4px; font-size: 21px; font-weight: 700; }
	.ttl .dc .cl { font-weight: 400; }
	.when { text-align: right; align-self: center; font-size: 15px; line-height: 1.3; white-space: nowrap; }
	.when b { display: block; font-size: 30px; font-variant-numeric: tabular-nums; }
	.flow { display: flex; gap: 10px; margin: 10px 0 0; font-size: 16px; font-weight: 700; }
	.flow span { border: 2.5px solid #000; border-radius: 6px; padding: 4px 10px; }
	.flow .go { background: #000; color: #fff; }
	.music { margin: 6px 0 0; font-size: 13px; }
	.music.bad { font-weight: 900; font-size: 18px; border: 3px solid #000; border-radius: 6px; padding: 4px 10px; display: inline-block; }
	h2 { margin: 14px 0 6px; font-size: 15px; letter-spacing: .12em; text-transform: uppercase; border-bottom: 2px solid #000; padding-bottom: 2px; }
	.cues { width: 100%; border-collapse: collapse; }
	.cues td { padding: .28em .4em; border-bottom: 1.5px solid #000; vertical-align: top; }
	.cues .t { width: 4.2em; font-size: 1.45em; font-weight: 900; font-variant-numeric: tabular-nums; font-family: Consolas, "Courier New", monospace; white-space: nowrap; }
	.cues .k { width: 5.2em; }
	.cues .x { font-size: 1.3em; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
	.tag { display: inline-block; min-width: 4.2em; text-align: center; font-weight: 900; font-size: .95em; padding: .12em .3em; border: 2.5px solid #000; border-radius: 4px; }
	.tag-light { background: #000; color: #fff; }
	.tag-spot { border-style: double; border-width: 4px; }
	.tag-sound { border-radius: 999px; }
	.tag-stage { background: repeating-linear-gradient(135deg, #fff 0 4px, #ccc 4px 8px); }
	.tag-prop { border-style: dashed; }
	.tag-note { border-color: #666; color: #333; font-weight: 700; }
	.none { font-size: 1.1em; font-style: italic; padding: .3em 0; }
	.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 0 18px; }
	.props { margin: 0; padding-left: 1.1em; font-size: 1.15em; font-weight: 700; line-height: 1.35; }
	.notes { font-size: 1.15em; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; }
	.next { margin-top: auto; display: flex; gap: 12px; align-items: center; border: 4px solid #000; border-radius: 8px; padding: 8px 12px; font-size: 21px; }
	.next .l { font-size: 13px; font-weight: 900; letter-spacing: .12em; background: #000; color: #fff; padding: 4px 8px; border-radius: 4px; }
	.next .nd, .nd { font-weight: 400; }
	.spacer { flex: 1; min-height: 10px; }

	/* intermission page */
	.brk { flex: 1; display: flex; flex-direction: column; justify-content: center; text-align: center; border: 6px solid #000; border-radius: 12px; margin-bottom: 14px; }
	.brk h1 { margin: 0; font-size: 60px; font-weight: 900; letter-spacing: .04em; }
	.brk p { margin: 10px 0 0; font-size: 26px; font-weight: 700; }

	/* cover */
	.cover h1 { margin: 0; font-size: 40px; font-weight: 900; line-height: 1.1; }
	.cover .meta { margin: 6px 0 0; font-size: 19px; font-weight: 700; }
	.cover .sum { margin: 4px 0 10px; font-size: 15px; }
	.cover .shownotes { font-size: 15px; white-space: pre-wrap; border: 2px solid #000; border-radius: 6px; padding: 6px 10px; margin-bottom: 10px; }
	.order { width: 100%; border-collapse: collapse; font-size: calc(15px * var(--s)); }
	.order th { text-align: left; font-size: .8em; letter-spacing: .08em; text-transform: uppercase; border-bottom: 3px solid #000; padding: 3px 5px; }
	.order td { padding: 4px 5px; border-bottom: 1px solid #000; vertical-align: top; }
	.order .n { font-weight: 900; width: 2.6em; }
	.order .r { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; width: 1%; }
	.order tr.b td { font-weight: 900; text-align: center; background: #e6e6e6; }
	.draft { margin: 8px 0 0; font-size: 13px; font-weight: 700; border: 2px dashed #000; padding: 4px 8px; }

	@media print {
		.bar { display: none; }
		.sheet { margin: 0; box-shadow: none; break-after: page; page-break-after: always; }
		.sheet:last-child { break-after: auto; page-break-after: auto; }
	}
	@media screen {
		.sheet { width: 8.5in; height: 11in; padding: .45in; }
		.a4 .sheet { width: 8.27in; height: 11.69in; }
	}
</style>
</head>
<body>
<div class="bar">
	<button type="button" onclick="window.print()"><?php esc_html_e( 'Print', 'recital-live' ); ?></button>
	<label><?php esc_html_e( 'Paper', 'recital-live' ); ?>
		<select id="paper"><option value="letter">Letter</option><option value="a4">A4</option></select>
	</label>
	<span><?php echo $e( sprintf( _n( '%d number', '%d numbers', $d['tracks'], 'recital-live' ), $d['tracks'] ) ); ?>, <?php echo $e( sprintf( _n( '%d page', '%d pages', $total_pages, 'recital-live' ), $total_pages ) ); ?></span>
	<?php if ( $d['dirty'] ) : ?>
		<span class="warn"><?php esc_html_e( 'Printed from the draft: it has changes that are not published yet.', 'recital-live' ); ?></span>
	<?php endif; ?>
</div>

<section class="sheet cover"><div class="fit">
	<h1><?php echo $e( $d['title'] ); ?></h1>
	<?php if ( $meta ) : ?><p class="meta"><?php echo $e( implode( ' · ', $meta ) ); ?></p><?php endif; ?>
	<p class="sum">
		<?php
		echo $e(
			sprintf(
				/* translators: 1: number of numbers, 2: running time */
				_n( '%1$d number, about %2$s of music and intermissions', '%1$d numbers, about %2$s of music and intermissions', $d['tracks'], 'recital-live' ),
				$d['tracks'],
				recital_live_rundown_mmss( $d['total'] )
			)
		);
		if ( null !== $d['start'] ) {
			echo $e( ' · ' . sprintf( __( 'ends about %s', 'recital-live' ), recital_live_rundown_clock( $d['start'] + $d['total'] / 60 ) ) );
		}
		?>
	</p>
	<?php if ( ! empty( $d['show']['notes'] ) ) : ?><div class="shownotes"><?php echo $e( $d['show']['notes'] ); ?></div><?php endif; ?>
	<table class="order">
		<thead><tr><th>#</th><th><?php esc_html_e( 'Number', 'recital-live' ); ?></th><th class="r"><?php esc_html_e( 'Cues', 'recital-live' ); ?></th><th class="r"><?php esc_html_e( 'Length', 'recital-live' ); ?></th><th class="r"><?php esc_html_e( 'Starts', 'recital-live' ); ?></th></tr></thead>
		<tbody>
		<?php foreach ( $d['pages'] as $p ) : ?>
			<?php if ( 'break' === $p['kind'] ) : ?>
				<tr class="b"><td colspan="5"><?php echo $e( sprintf( __( 'Intermission, %d min', 'recital-live' ), $p['minutes'] ) ); ?> · <?php echo $e( $when( $p['at'] ) ); ?></td></tr>
			<?php else : ?>
				<tr><td class="n">#<?php echo (int) $p['num']; ?></td><td><b><?php echo $e( $p['title'] ); ?></b><?php echo '' !== $p['dance'] ? ' · ' . $e( $p['dance'] ) : ''; ?><?php echo '' !== $p['class'] ? ' <span class="nd">(' . $e( $p['class'] ) . ')</span>' : ''; ?></td>
					<td class="r"><?php echo count( $p['cues'] ) ? (int) count( $p['cues'] ) : '–'; ?></td><td class="r"><?php echo $p['len'] ? $e( recital_live_rundown_mmss( $p['len'] ) ) : '?'; ?></td><td class="r"><?php echo $e( $when( $p['at'] ) ); ?></td></tr>
			<?php endif; ?>
		<?php endforeach; ?>
		</tbody>
	</table>
	<?php if ( $d['dirty'] ) : ?><p class="draft"><?php esc_html_e( 'Printed from the draft: some changes are not published to the show player yet.', 'recital-live' ); ?></p><?php endif; ?>
	<div class="spacer"></div>
	<?php echo $foot( 1 ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
</div></section>

	<?php
	$page = 1;
	foreach ( $d['pages'] as $p ) :
		$page++;
		if ( 'break' === $p['kind'] ) :
			?>
<section class="sheet"><div class="fit">
	<div class="brk">
		<h1><?php esc_html_e( 'INTERMISSION', 'recital-live' ); ?></h1>
		<p><?php echo $e( sprintf( __( '%d minutes', 'recital-live' ), $p['minutes'] ) ); ?> · <?php echo $e( sprintf( __( 'starts about %s', 'recital-live' ), $when( $p['at'] ) ) ); ?></p>
		<?php if ( '' !== $p['message'] ) : ?><p><?php echo $e( $p['message'] ); ?></p><?php endif; ?>
	</div>
	<?php if ( $p['next'] ) : ?><div class="next"><span class="l"><?php esc_html_e( 'NEXT UP', 'recital-live' ); ?></span><span><?php echo $name( $p['next'] ); // phpcs:ignore ?></span></div><?php endif; ?>
	<div style="height:10px"></div>
	<?php echo $foot( $page ); // phpcs:ignore ?>
</div></section>
			<?php
			continue;
		endif;
		$starts = array(
			'go'       => array( 'go', __( 'Starts on GO', 'recital-live' ) ),
			'straight' => array( '', __( 'Starts straight after the last number', 'recital-live' ) ),
			'xfade'    => array( '', sprintf( __( 'Crossfades in (%s s)', 'recital-live' ), rtrim( rtrim( number_format( $p['prev_xfade'], 1 ), '0' ), '.' ) ) ),
		);
		$ends   = 'crossfade' === $p['transition'] ? sprintf( __( 'Ends: crossfades (%s s) into the next', 'recital-live' ), rtrim( rtrim( number_format( $p['xfade'], 1 ), '0' ), '.' ) ) : ( 'straight' === $p['transition'] ? __( 'Ends: next number starts straight away', 'recital-live' ) : __( 'Ends: wait for GO', 'recital-live' ) );
		$st     = $starts[ $p['starts'] ];
		$many   = count( $p['cues'] ) > 14;
		?>
<section class="sheet track" data-num="<?php echo (int) $p['num']; ?>"><div class="fit">
	<div class="head">
		<div class="num"><?php echo (int) $p['num']; ?></div>
		<div class="ttl"><h1><?php echo $e( $p['title'] ); ?></h1>
			<?php if ( '' !== $p['dance'] || '' !== $p['class'] ) : ?><div class="dc"><?php echo $e( $p['dance'] ); ?><?php echo '' !== $p['class'] ? ' <span class="cl">· ' . $e( $p['class'] ) . '</span>' : ''; ?></div><?php endif; ?>
		</div>
		<div class="when"><?php esc_html_e( 'Length', 'recital-live' ); ?><b><?php echo $p['len'] ? $e( recital_live_rundown_mmss( $p['len'] ) ) : '?'; ?></b><?php esc_html_e( 'Starts about', 'recital-live' ); ?> <?php echo $e( $when( $p['at'] ) ); ?></div>
	</div>
	<div class="flow"><span class="<?php echo esc_attr( $st[0] ); ?>"><?php echo $e( $st[1] ); ?></span><span><?php echo $e( $ends ); ?></span></div>
	<p class="music<?php echo ( $p['missing'] || ! $p['file'] ) ? ' bad' : ''; ?>"><?php echo $p['file'] ? $e( sprintf( __( 'Music: %s', 'recital-live' ), $p['file'] ) ) . ( $p['missing'] ? ' — ' . $e( __( 'MISSING', 'recital-live' ) ) : '' ) : $e( __( 'NO MUSIC UPLOADED YET', 'recital-live' ) ); ?></p>

	<h2><?php echo $e( sprintf( _n( 'Cue (%d)', 'Cues (%d)', count( $p['cues'] ), 'recital-live' ), count( $p['cues'] ) ) ); ?></h2>
	<?php if ( $p['cues'] ) : ?>
		<?php $chunks = $many ? array_chunk( $p['cues'], (int) ceil( count( $p['cues'] ) / 2 ) ) : array( $p['cues'] ); ?>
		<div class="<?php echo $many ? 'cols' : ''; ?>">
		<?php foreach ( $chunks as $chunk ) : ?>
			<table class="cues"><tbody>
			<?php foreach ( $chunk as $c ) : $ty = isset( $types[ $c['type'] ] ) ? $types[ $c['type'] ] : $types['note']; ?>
				<tr><td class="t"><?php echo $e( recital_live_rundown_cue_time( $c['t'] ) ); ?></td><td class="k"><span class="tag tag-<?php echo esc_attr( isset( $types[ $c['type'] ] ) ? $c['type'] : 'note' ); ?>" title="<?php echo esc_attr( $ty[1] ); ?>"><?php echo $e( $ty[0] ); ?></span></td><td class="x"><?php echo '' !== $c['text'] ? $e( $c['text'] ) : $e( $ty[1] ); ?></td></tr>
			<?php endforeach; ?>
			</tbody></table>
		<?php endforeach; ?>
		</div>
	<?php else : ?>
		<p class="none"><?php esc_html_e( 'No cues', 'recital-live' ); ?></p>
	<?php endif; ?>

	<?php if ( $p['props'] || '' !== $p['notes'] ) : ?>
	<div class="cols">
		<div><h2><?php esc_html_e( 'Props', 'recital-live' ); ?></h2><?php if ( $p['props'] ) : ?><ul class="props"><?php foreach ( $p['props'] as $pr ) : ?><li><?php echo $e( $pr ); ?></li><?php endforeach; ?></ul><?php else : ?><p class="none"><?php esc_html_e( 'None', 'recital-live' ); ?></p><?php endif; ?></div>
		<div><h2><?php esc_html_e( 'Notes for the crew', 'recital-live' ); ?></h2><?php if ( '' !== $p['notes'] ) : ?><div class="notes"><?php echo $e( $p['notes'] ); ?></div><?php else : ?><p class="none"><?php esc_html_e( 'None', 'recital-live' ); ?></p><?php endif; ?></div>
	</div>
	<?php endif; ?>

	<div class="spacer"></div>
	<?php if ( $p['next'] ) : ?>
		<div class="next"><span class="l"><?php esc_html_e( 'NEXT UP', 'recital-live' ); ?></span><span><?php echo $name( $p['next'] ); // phpcs:ignore ?></span></div>
	<?php else : ?>
		<div class="next"><span class="l"><?php esc_html_e( 'LAST NUMBER', 'recital-live' ); ?></span><span><?php esc_html_e( 'End of the show', 'recital-live' ); ?></span></div>
	<?php endif; ?>
	<div style="height:10px"></div>
	<?php echo $foot( $page ); // phpcs:ignore ?>
</div></section>
	<?php endforeach; ?>

<script>
// Each sheet must fit one page: if a number has a lot on it, its type gets smaller until it does.
(function () {
	function fitAll() {
		document.querySelectorAll('.sheet').forEach(function (sh) {
			var f = sh.querySelector('.fit'), s = 1;
			f.style.setProperty('--s', '1');
			while (s > 0.5 && (f.scrollHeight > f.clientHeight + 1 || sh.scrollHeight > sh.clientHeight + 1)) {
				s -= 0.05; f.style.setProperty('--s', s.toFixed(2));
			}
			sh.dataset.scale = s.toFixed(2);
		});
	}
	var paper = document.getElementById('paper');
	try { var saved = localStorage.getItem('rl-rundown-paper'); if (saved) paper.value = saved; } catch (e) {}
	function setPaper() {
		document.body.classList.toggle('a4', paper.value === 'a4');
		var st = document.getElementById('rl-page') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'rl-page' }));
		st.textContent = '@page { size: ' + (paper.value === 'a4' ? 'A4' : 'letter') + '; margin: 0.45in; }';
		try { localStorage.setItem('rl-rundown-paper', paper.value); } catch (e) {}
		fitAll();
	}
	paper.addEventListener('change', setPaper);
	setPaper();
	window.addEventListener('beforeprint', fitAll);
	if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAll);
})();
</script>
</body>
</html>
	<?php
	return ob_get_clean();
}
