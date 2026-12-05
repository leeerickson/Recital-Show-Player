<?php
/**
 * Recital Live: the show's playlist, built on the website and pulled by the Recital Show Player.
 *
 * The studio owner edits a draft (show details, running order, music, intermissions, lobby music, hot sounds,
 * props and cues). "Publish to the show player" copies the draft to the published playlist and bumps its
 * revision. The desktop app reads the published playlist with the show's desktop key, downloads the music
 * from the Media Library, and is told about new revisions in the reply to the status it already sends.
 * See show-player/PROTOCOL.md.
 *
 * @package RecitalLive
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'RECITAL_LIVE_CUE_TYPES', array( 'light', 'prop', 'spot', 'sound', 'stage', 'note' ) );
define( 'RECITAL_LIVE_TRANSITIONS', array( 'stop', 'straight', 'crossfade' ) );
// Uploads arrive in pieces this big, so big videos get past the host's upload limit.
define( 'RECITAL_LIVE_CHUNK', 2 * 1024 * 1024 );

/* ---------- cleaning what the editor sends ---------- */

/**
 * A short line of text, at most $max characters.
 *
 * @param mixed $v   Value.
 * @param int   $max Length.
 * @return string
 */
function recital_live_pl_text( $v, $max = 160 ) {
	$v = is_scalar( $v ) ? sanitize_text_field( (string) $v ) : '';
	return function_exists( 'mb_substr' ) ? mb_substr( $v, 0, $max ) : substr( $v, 0, $max );
}

/**
 * Several lines of text (notes), at most $max characters.
 *
 * @param mixed $v   Value.
 * @param int   $max Length.
 * @return string
 */
function recital_live_pl_lines( $v, $max = 2000 ) {
	$v = is_scalar( $v ) ? (string) $v : '';
	$v = function_exists( 'sanitize_textarea_field' ) ? sanitize_textarea_field( $v ) : trim( wp_strip_all_tags( $v ) );
	return function_exists( 'mb_substr' ) ? mb_substr( $v, 0, $max ) : substr( $v, 0, $max );
}

/**
 * A stable id: kept if it looks like one, otherwise a new one.
 *
 * @param mixed $v Value.
 * @return string
 */
function recital_live_pl_id( $v ) {
	return ( is_string( $v ) && preg_match( '/^[A-Za-z0-9_-]{1,40}$/', $v ) ) ? $v : 'w' . wp_generate_password( 10, false );
}

/**
 * A number between $lo and $hi, rounded to one decimal.
 *
 * @param mixed $v  Value.
 * @param float $lo Lowest.
 * @param float $hi Highest.
 * @param float $d  Default when it isn't a number.
 * @return float
 */
function recital_live_pl_num( $v, $lo, $hi, $d ) {
	if ( ! is_numeric( $v ) ) {
		return $d;
	}
	return round( max( $lo, min( $hi, (float) $v ) ), 1 );
}

/**
 * The cues of one song.
 *
 * @param mixed $list Cues.
 * @return array
 */
function recital_live_pl_cues( $list ) {
	$out = array();
	foreach ( array_slice( is_array( $list ) ? $list : array(), 0, 300 ) as $c ) {
		if ( ! is_array( $c ) ) {
			continue;
		}
		$type  = isset( $c['type'] ) && in_array( $c['type'], RECITAL_LIVE_CUE_TYPES, true ) ? $c['type'] : 'note';
		$out[] = array(
			'id'   => recital_live_pl_id( isset( $c['id'] ) ? $c['id'] : '' ),
			't'    => recital_live_pl_num( isset( $c['t'] ) ? $c['t'] : 0, 0, 36000, 0 ),
			'type' => $type,
			'text' => recital_live_pl_text( isset( $c['text'] ) ? $c['text'] : '', 200 ),
		);
	}
	usort(
		$out,
		function ( $a, $b ) {
			return $a['t'] <=> $b['t'];
		}
	);
	return $out;
}

/**
 * A Media Library file id (0 for none).
 *
 * @param mixed $v Value.
 * @return int
 */
function recital_live_pl_file( $v ) {
	return is_numeric( $v ) ? max( 0, (int) $v ) : 0;
}

/**
 * Cleans a playlist sent by the editor (or stored earlier) into the shape the desktop app expects.
 *
 * @param mixed $in Decoded JSON (arrays).
 * @return array
 */
function recital_live_pl_clean( $in ) {
	$in   = is_array( $in ) ? $in : array();
	$show = isset( $in['show'] ) && is_array( $in['show'] ) ? $in['show'] : array();
	$time = function ( $v ) {
		return ( is_string( $v ) && preg_match( '/^([01]\d|2[0-3]):[0-5]\d$/', $v ) ) ? $v : '';
	};
	$out  = array(
		'show'  => array(
			'date'  => ( isset( $show['date'] ) && is_string( $show['date'] ) && preg_match( '/^\d{4}-\d{2}-\d{2}$/', $show['date'] ) ) ? $show['date'] : '',
			'time'  => $time( isset( $show['time'] ) ? $show['time'] : '' ),
			'doors' => $time( isset( $show['doors'] ) ? $show['doors'] : '' ),
			'venue' => recital_live_pl_text( isset( $show['venue'] ) ? $show['venue'] : '' ),
			'notes' => recital_live_pl_lines( isset( $show['notes'] ) ? $show['notes'] : '' ),
		),
		'items' => array(),
		'lobby' => array(),
		'hots'  => array(),
	);
	$seen = array();
	$uniq = function ( $id ) use ( &$seen ) {
		while ( isset( $seen[ $id ] ) ) {
			$id = recital_live_pl_id( '' );
		}
		$seen[ $id ] = true;
		return $id;
	};
	foreach ( array_slice( isset( $in['items'] ) && is_array( $in['items'] ) ? $in['items'] : array(), 0, 400 ) as $it ) {
		if ( ! is_array( $it ) ) {
			continue;
		}
		$id = $uniq( recital_live_pl_id( isset( $it['id'] ) ? $it['id'] : '' ) );
		if ( isset( $it['kind'] ) && 'break' === $it['kind'] ) {
			$out['items'][] = array(
				'id'      => $id,
				'kind'    => 'break',
				'minutes' => (int) recital_live_pl_num( isset( $it['minutes'] ) ? $it['minutes'] : 15, 1, 90, 15 ),
				'message' => recital_live_pl_text( isset( $it['message'] ) ? $it['message'] : '', 200 ),
			);
			continue;
		}
		$props = array();
		foreach ( array_slice( isset( $it['props'] ) && is_array( $it['props'] ) ? $it['props'] : array(), 0, 60 ) as $p ) {
			$p = recital_live_pl_text( $p );
			if ( '' !== $p ) {
				$props[] = $p;
			}
		}
		$out['items'][] = array(
			'id'         => $id,
			'kind'       => 'track',
			'title'      => recital_live_pl_text( isset( $it['title'] ) ? $it['title'] : '' ),
			'dance'      => recital_live_pl_text( isset( $it['dance'] ) ? $it['dance'] : '' ),
			'class'      => recital_live_pl_text( isset( $it['class'] ) ? $it['class'] : '' ),
			'notes'      => recital_live_pl_lines( isset( $it['notes'] ) ? $it['notes'] : '' ),
			'transition' => isset( $it['transition'] ) && in_array( $it['transition'], RECITAL_LIVE_TRANSITIONS, true ) ? $it['transition'] : 'stop',
			'xfade'      => recital_live_pl_num( isset( $it['xfade'] ) ? $it['xfade'] : 3, 0.5, 30, 3 ),
			'enabled'    => ! isset( $it['enabled'] ) || false !== $it['enabled'],
			'show_props' => ! isset( $it['show_props'] ) || false !== $it['show_props'],
			'props'      => $props,
			'cues'       => recital_live_pl_cues( isset( $it['cues'] ) ? $it['cues'] : array() ),
			'file'       => recital_live_pl_file( isset( $it['file'] ) ? $it['file'] : 0 ),
		);
	}
	foreach ( array_slice( isset( $in['lobby'] ) && is_array( $in['lobby'] ) ? $in['lobby'] : array(), 0, 200 ) as $it ) {
		if ( ! is_array( $it ) || ! recital_live_pl_file( isset( $it['file'] ) ? $it['file'] : 0 ) ) {
			continue;
		}
		$out['lobby'][] = array(
			'id'    => $uniq( recital_live_pl_id( isset( $it['id'] ) ? $it['id'] : '' ) ),
			'title' => recital_live_pl_text( isset( $it['title'] ) ? $it['title'] : '' ),
			'file'  => recital_live_pl_file( $it['file'] ),
		);
	}
	$hots = isset( $in['hots'] ) && is_array( $in['hots'] ) ? array_values( $in['hots'] ) : array();
	for ( $i = 0; $i < 8; $i++ ) {
		$h = isset( $hots[ $i ] ) && is_array( $hots[ $i ] ) ? $hots[ $i ] : null;
		if ( ! $h || ! recital_live_pl_file( isset( $h['file'] ) ? $h['file'] : 0 ) ) {
			$out['hots'][] = null;
			continue;
		}
		$out['hots'][] = array(
			'id'    => $uniq( recital_live_pl_id( isset( $h['id'] ) ? $h['id'] : '' ) ),
			'label' => recital_live_pl_text( isset( $h['label'] ) ? $h['label'] : '', 24 ),
			'color' => (int) recital_live_pl_num( isset( $h['color'] ) ? $h['color'] : ( $i % 6 ) + 1, 1, 6, 1 ),
			'file'  => recital_live_pl_file( $h['file'] ),
		);
	}
	return $out;
}

/* ---------- storage ---------- */

/**
 * Reads a stored playlist document as arrays.
 *
 * @param int    $post_id Show ID.
 * @param string $key     '_rl_pl' (the draft) or '_rl_pl_pub' (published).
 * @return array|null
 */
function recital_live_pl_get( $post_id, $key = '_rl_pl' ) {
	$data = json_decode( (string) get_post_meta( $post_id, $key, true ), true );
	return is_array( $data ) ? $data : null;
}

/**
 * The draft, or an empty one.
 *
 * @param int $post_id Show ID.
 * @return array
 */
function recital_live_pl_draft( $post_id ) {
	$d = recital_live_pl_get( $post_id, '_rl_pl' );
	return $d ? $d : recital_live_pl_clean( array() );
}

/**
 * Saves a document in post meta, slashed (update_post_meta() unslashes).
 *
 * @param int    $post_id Show ID.
 * @param string $key     Meta key.
 * @param mixed  $data    Document.
 */
function recital_live_pl_put( $post_id, $key, $data ) {
	update_post_meta( $post_id, $key, wp_slash( wp_json_encode( $data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE ) ) );
}

/**
 * The published revision (0 when nothing has been published).
 *
 * @param int $post_id Show ID.
 * @return int
 */
function recital_live_pl_rev( $post_id ) {
	return (int) get_post_meta( $post_id, '_rl_pl_rev', true );
}

/**
 * Saves the draft.
 *
 * @param int   $post_id Show ID.
 * @param mixed $in      Playlist from the editor.
 * @return array The cleaned draft.
 */
function recital_live_pl_save_draft( $post_id, $in ) {
	$draft = recital_live_pl_clean( $in );
	recital_live_pl_put( $post_id, '_rl_pl', $draft );
	return $draft;
}

/**
 * Just the editable part of a published document, to compare it with the draft.
 *
 * @param array|null $doc Published document.
 * @return array
 */
function recital_live_pl_body( $doc ) {
	if ( ! is_array( $doc ) ) {
		return recital_live_pl_clean( array() );
	}
	return array(
		'show'  => array_intersect_key( isset( $doc['show'] ) ? $doc['show'] : array(), array_flip( array( 'date', 'time', 'doors', 'venue', 'notes' ) ) ),
		'items' => isset( $doc['items'] ) ? $doc['items'] : array(),
		'lobby' => isset( $doc['lobby'] ) ? $doc['lobby'] : array(),
		'hots'  => isset( $doc['hots'] ) ? $doc['hots'] : array(),
	);
}

/**
 * True when the draft differs from what was published.
 *
 * @param int $post_id Show ID.
 * @return bool
 */
function recital_live_pl_dirty( $post_id ) {
	$draft = recital_live_pl_get( $post_id, '_rl_pl' );
	if ( ! $draft ) {
		return false;
	}
	$pub = recital_live_pl_body( recital_live_pl_get( $post_id, '_rl_pl_pub' ) );
	$a   = recital_live_pl_clean( $draft );
	$b   = recital_live_pl_clean( $pub );
	return wp_json_encode( $a ) !== wp_json_encode( $b ) || ( ! recital_live_pl_rev( $post_id ) && ( $a['items'] || $a['lobby'] || array_filter( $a['hots'] ) ) );
}

/* ---------- files ---------- */

/**
 * What the desktop app needs to download and check one Media Library file.
 * The SHA-256 is worked out once and kept with the file (it is redone if the file changes).
 *
 * @param int $att_id Attachment ID.
 * @return array|null
 */
function recital_live_pl_file_info( $att_id ) {
	$att = get_post( $att_id );
	if ( ! $att || 'attachment' !== $att->post_type ) {
		return null;
	}
	$path = get_attached_file( $att_id );
	$url  = wp_get_attachment_url( $att_id );
	if ( ! $path || ! $url || ! file_exists( $path ) ) {
		return null;
	}
	$size  = (int) filesize( $path );
	$mtime = (int) filemtime( $path );
	$memo  = explode( ':', (string) get_post_meta( $att_id, '_rl_sha256', true ) );
	if ( 3 === count( $memo ) && (int) $memo[0] === $size && (int) $memo[1] === $mtime && 64 === strlen( $memo[2] ) ) {
		$sha = $memo[2];
	} else {
		$sha = hash_file( 'sha256', $path );
		update_post_meta( $att_id, '_rl_sha256', $size . ':' . $mtime . ':' . $sha );
	}
	$meta = wp_get_attachment_metadata( $att_id );
	return array(
		'id'     => (int) $att_id,
		'name'   => wp_basename( $path ),
		'url'    => $url,
		'size'   => $size,
		'sha256' => $sha,
		'mime'   => (string) get_post_mime_type( $att_id ),
		'length' => is_array( $meta ) && isset( $meta['length'] ) ? (float) $meta['length'] : null,
	);
}

/**
 * Light details for the editor (no hashing): name, length and address.
 *
 * @param int $att_id Attachment ID.
 * @return array|null
 */
function recital_live_pl_file_label( $att_id ) {
	$att = get_post( $att_id );
	if ( ! $att || 'attachment' !== $att->post_type ) {
		return null;
	}
	$path = get_attached_file( $att_id );
	$meta = wp_get_attachment_metadata( $att_id );
	return array(
		'id'      => (int) $att_id,
		'name'    => $path ? wp_basename( $path ) : $att->post_title,
		'url'     => (string) wp_get_attachment_url( $att_id ),
		'length'  => is_array( $meta ) && isset( $meta['length'] ) ? (float) $meta['length'] : null,
		'missing' => ! $path || ! file_exists( $path ),
	);
}

/**
 * Every file a playlist uses.
 *
 * @param array $pl Playlist.
 * @return int[]
 */
function recital_live_pl_file_ids( $pl ) {
	$ids = array();
	foreach ( array( 'items', 'lobby', 'hots' ) as $k ) {
		foreach ( isset( $pl[ $k ] ) && is_array( $pl[ $k ] ) ? $pl[ $k ] : array() as $it ) {
			if ( is_array( $it ) && ! empty( $it['file'] ) ) {
				$ids[ (int) $it['file'] ] = true;
			}
		}
	}
	return array_keys( $ids );
}

/* ---------- publishing ---------- */

/**
 * A song's name for the change list: "#3 Rise Up (Senior Jazz)".
 *
 * @param array $it  Item.
 * @param int   $num Number in the running order (0 to leave it out).
 * @return string
 */
function recital_live_pl_name( $it, $num = 0 ) {
	$t = '' !== $it['title'] ? $it['title'] : __( 'Untitled song', 'recital-live' );
	if ( '' !== $it['dance'] ) {
		$t .= ' (' . $it['dance'] . ')';
	}
	return $num ? '#' . $num . ' ' . $t : $t;
}

/**
 * What changed between two published playlists, in words for people.
 *
 * @param array|null $old Previous published document (null for the first time).
 * @param array      $new New published document.
 * @return string[]
 */
function recital_live_pl_diff( $old, $new ) {
	if ( ! is_array( $old ) ) {
		$n = count(
			array_filter(
				$new['items'],
				function ( $i ) {
					return 'track' === $i['kind'] && $i['enabled'];
				}
			)
		);
		/* translators: %d: number of songs */
		return array( sprintf( _n( 'First version: %d song', 'First version: %d songs', $n, 'recital-live' ), $n ) );
	}
	$out   = array();
	$index = function ( $items ) {
		$map = array();
		$n   = 0;
		foreach ( $items as $it ) {
			if ( 'track' === $it['kind'] && $it['enabled'] ) {
				++$n;
			}
			$map[ $it['id'] ] = array( $it, 'track' === $it['kind'] && $it['enabled'] ? $n : 0 );
		}
		return $map;
	};
	$a     = $index( $old['items'] );
	$b     = $index( $new['items'] );
	$files = function ( $doc, $id ) {
		return $id && isset( $doc['files'][ $id ]['sha256'] ) ? $doc['files'][ $id ]['sha256'] : (string) $id;
	};
	$words = array(
		'title'      => __( 'song title', 'recital-live' ),
		'dance'      => __( 'dance', 'recital-live' ),
		'class'      => __( 'class', 'recital-live' ),
		'notes'      => __( 'notes', 'recital-live' ),
		'transition' => __( 'what happens after it', 'recital-live' ),
		'xfade'      => __( 'crossfade length', 'recital-live' ),
		'enabled'    => __( 'in or out of the show', 'recital-live' ),
		'show_props' => __( 'props on phones', 'recital-live' ),
		'props'      => __( 'props', 'recital-live' ),
		'cues'       => __( 'cues', 'recital-live' ),
	);
	foreach ( $b as $id => $pair ) {
		list( $it, $num ) = $pair;
		if ( ! isset( $a[ $id ] ) ) {
			/* translators: %s: song */
			$out[] = 'break' === $it['kind'] ? sprintf( __( 'Intermission added (%d min)', 'recital-live' ), $it['minutes'] ) : sprintf( __( 'Added %s', 'recital-live' ), recital_live_pl_name( $it, $num ) );
			continue;
		}
		$was = $a[ $id ][0];
		if ( 'break' === $it['kind'] ) {
			if ( $was['minutes'] !== $it['minutes'] || $was['message'] !== $it['message'] ) {
				$out[] = __( 'Intermission changed', 'recital-live' );
			}
			continue;
		}
		if ( $files( $old, $was['file'] ) !== $files( $new, $it['file'] ) ) {
			/* translators: %s: song */
			$out[] = sprintf( __( 'New music for %s', 'recital-live' ), recital_live_pl_name( $it, $num ) );
		}
		$what = array();
		foreach ( $words as $k => $w ) {
			if ( wp_json_encode( isset( $was[ $k ] ) ? $was[ $k ] : null ) !== wp_json_encode( $it[ $k ] ) ) {
				$what[] = $w;
			}
		}
		if ( $what ) {
			/* translators: 1: song, 2: list of what changed */
			$out[] = sprintf( __( 'Changed %1$s: %2$s', 'recital-live' ), recital_live_pl_name( $it, $num ), implode( ', ', $what ) );
		}
	}
	foreach ( $a as $id => $pair ) {
		if ( ! isset( $b[ $id ] ) ) {
			/* translators: %s: song */
			$out[] = 'break' === $pair[0]['kind'] ? __( 'Intermission removed', 'recital-live' ) : sprintf( __( 'Removed %s', 'recital-live' ), recital_live_pl_name( $pair[0] ) );
		}
	}
	$order = function ( $items, $keep ) {
		return array_values(
			array_filter(
				array_map(
					function ( $i ) {
						return $i['id'];
					},
					$items
				),
				function ( $id ) use ( $keep ) {
					return isset( $keep[ $id ] );
				}
			)
		);
	};
	if ( $order( $old['items'], $b ) !== $order( $new['items'], $a ) ) {
		$out[] = __( 'Running order changed', 'recital-live' );
	}
	if ( wp_json_encode( $old['show'] ) !== wp_json_encode( $new['show'] ) ) {
		$out[] = __( 'Show details changed', 'recital-live' );
	}
	$sig = function ( $doc, $k ) use ( $files ) {
		$s = array();
		foreach ( $doc[ $k ] as $it ) {
			$s[] = $it ? array( $it, $files( $doc, $it['file'] ) ) : null;
		}
		return wp_json_encode( $s );
	};
	if ( $sig( $old, 'lobby' ) !== $sig( $new, 'lobby' ) ) {
		$out[] = __( 'Lobby music changed', 'recital-live' );
	}
	if ( $sig( $old, 'hots' ) !== $sig( $new, 'hots' ) ) {
		$out[] = __( 'Hot sounds changed', 'recital-live' );
	}
	return $out;
}

/**
 * Adds a line to the show's publish history (the last 20 are kept).
 *
 * @param int      $post_id Show ID.
 * @param int      $rev     Revision.
 * @param string   $by      'website' or 'desk'.
 * @param string[] $changes What changed.
 */
function recital_live_pl_log( $post_id, $rev, $by, $changes ) {
	$log   = json_decode( (string) get_post_meta( $post_id, '_rl_pl_log', true ), true );
	$log   = is_array( $log ) ? $log : array();
	$user  = function_exists( 'wp_get_current_user' ) ? wp_get_current_user() : null;
	$log[] = array(
		'rev'     => $rev,
		'at'      => recital_live_now_ms(),
		'by'      => $by,
		'who'     => ( 'website' === $by && $user && ! empty( $user->display_name ) ) ? $user->display_name : '',
		'changes' => array_slice( $changes, 0, 60 ),
	);
	recital_live_pl_put( $post_id, '_rl_pl_log', array_slice( $log, -20 ) );
}

/**
 * The publish history, newest first.
 *
 * @param int $post_id Show ID.
 * @return array
 */
function recital_live_pl_history( $post_id ) {
	$log = json_decode( (string) get_post_meta( $post_id, '_rl_pl_log', true ), true );
	return is_array( $log ) ? array_reverse( $log ) : array();
}

/**
 * Builds the published document from a cleaned playlist: adds the show name, revision and file details.
 *
 * @param WP_Post $post Show.
 * @param array   $pl   Cleaned playlist.
 * @param int     $rev  Revision.
 * @return array { doc, warnings }
 */
function recital_live_pl_build( $post, $pl, $rev ) {
	$files    = array();
	$warnings = array();
	foreach ( recital_live_pl_file_ids( $pl ) as $id ) {
		$info = recital_live_pl_file_info( $id );
		if ( $info ) {
			$files[ (string) $id ] = $info;
		}
	}
	$n = 0;
	foreach ( $pl['items'] as $it ) {
		if ( 'track' !== $it['kind'] ) {
			continue;
		}
		if ( $it['enabled'] ) {
			++$n;
		}
		if ( ! $it['enabled'] ) {
			continue;
		}
		if ( ! $it['file'] ) {
			/* translators: %s: song */
			$warnings[] = sprintf( __( '%s has no music yet.', 'recital-live' ), recital_live_pl_name( $it, $it['enabled'] ? $n : 0 ) );
		} elseif ( ! isset( $files[ (string) $it['file'] ] ) ) {
			/* translators: %s: song */
			$warnings[] = sprintf( __( 'The music for %s is missing from the Media Library.', 'recital-live' ), recital_live_pl_name( $it, $it['enabled'] ? $n : 0 ) );
		}
	}
	$show          = $pl['show'];
	$show['title'] = $post->post_title;
	$show['slug']  = $post->post_name;
	return array(
		'doc'      => array(
			'v'            => 1,
			'rev'          => $rev,
			'published_at' => recital_live_now_ms(),
			'show'         => $show,
			'items'        => $pl['items'],
			'lobby'        => $pl['lobby'],
			'hots'         => $pl['hots'],
			'files'        => (object) $files,
		),
		'warnings' => $warnings,
	);
}

/**
 * Publishes the draft to the show player.
 *
 * @param int $post_id Show ID.
 * @return array { ok, rev, changes, warnings, nothing }
 */
function recital_live_pl_publish( $post_id ) {
	$post  = get_post( $post_id );
	$draft = recital_live_pl_clean( recital_live_pl_draft( $post_id ) );
	$old   = recital_live_pl_get( $post_id, '_rl_pl_pub' );
	$rev   = recital_live_pl_rev( $post_id );
	$built = recital_live_pl_build( $post, $draft, $rev + 1 );
	$doc   = json_decode( wp_json_encode( $built['doc'] ), true );
	$doc['files'] = (array) $doc['files'];
	if ( $old ) {
		$old['files'] = isset( $old['files'] ) ? (array) $old['files'] : array();
	}
	$changes = recital_live_pl_diff( $old, $doc );
	if ( $old && ! $changes && ( isset( $old['show']['title'] ) ? $old['show']['title'] : '' ) === $post->post_title ) {
		return array(
			'ok'       => true,
			'nothing'  => true,
			'rev'      => $rev,
			'changes'  => array(),
			'warnings' => $built['warnings'],
		);
	}
	if ( $old && ! $changes ) {
		$changes[] = __( 'Show name changed', 'recital-live' );
	}
	recital_live_pl_put( $post_id, '_rl_pl_pub', $built['doc'] );
	recital_live_pl_put( $post_id, '_rl_pl', $draft );
	update_post_meta( $post_id, '_rl_pl_rev', (string) ( $rev + 1 ) );
	recital_live_pl_log( $post_id, $rev + 1, 'website', $changes );
	return array(
		'ok'       => true,
		'nothing'  => false,
		'rev'      => $rev + 1,
		'changes'  => $changes,
		'warnings' => $built['warnings'],
	);
}

/**
 * Cues sent back from the desk. They go into the published playlist (as a new revision) and into the draft
 * for every song whose cues the studio hasn't changed since publishing, so nobody's work is lost.
 *
 * @param int   $post_id Show ID.
 * @param array $items   item id => cues.
 * @return array { rev, changed, kept }
 */
function recital_live_pl_desk_cues( $post_id, $items ) {
	$pub   = recital_live_pl_get( $post_id, '_rl_pl_pub' );
	$draft = recital_live_pl_draft( $post_id );
	$rev   = recital_live_pl_rev( $post_id );
	$names = array();
	$kept  = array();
	$n     = 0;
	foreach ( $pub['items'] as &$it ) {
		if ( 'track' === $it['kind'] && $it['enabled'] ) {
			++$n;
		}
		if ( 'track' !== $it['kind'] || ! array_key_exists( $it['id'], $items ) ) {
			continue;
		}
		$cues = recital_live_pl_cues( $items[ $it['id'] ] );
		if ( wp_json_encode( $cues ) === wp_json_encode( $it['cues'] ) ) {
			continue;
		}
		foreach ( $draft['items'] as &$d ) {
			if ( $d['id'] === $it['id'] && 'track' === $d['kind'] ) {
				if ( wp_json_encode( $d['cues'] ) === wp_json_encode( $it['cues'] ) ) {
					$d['cues'] = $cues;
				} else {
					$kept[] = $it['id'];
				}
			}
		}
		unset( $d );
		$it['cues'] = $cues;
		$names[]    = recital_live_pl_name( $it, $it['enabled'] ? $n : 0 );
	}
	unset( $it );
	if ( ! $names ) {
		return array(
			'rev'     => $rev,
			'changed' => array(),
			'kept'    => array(),
		);
	}
	$pub['rev']          = $rev + 1;
	$pub['published_at'] = recital_live_now_ms();
	$pub['files']        = (object) ( isset( $pub['files'] ) ? $pub['files'] : array() );
	recital_live_pl_put( $post_id, '_rl_pl_pub', $pub );
	recital_live_pl_put( $post_id, '_rl_pl', $draft );
	update_post_meta( $post_id, '_rl_pl_rev', (string) ( $rev + 1 ) );
	$changes = array();
	foreach ( $names as $name ) {
		/* translators: %s: song */
		$changes[] = sprintf( __( 'Cues from the desk for %s', 'recital-live' ), $name );
	}
	recital_live_pl_log( $post_id, $rev + 1, 'desk', $changes );
	return array(
		'rev'     => $rev + 1,
		'changed' => $changes,
		'kept'    => $kept,
	);
}

/* ---------- chunked uploads ---------- */

/**
 * The private folder where pieces of an upload wait until the last one arrives.
 *
 * @return string|null
 */
function recital_live_incoming_dir() {
	$up = wp_upload_dir( null, false );
	if ( ! is_array( $up ) || ! empty( $up['error'] ) || empty( $up['basedir'] ) ) {
		return null;
	}
	$dir = $up['basedir'] . '/recital-live/incoming';
	if ( ! is_dir( $dir ) && ! wp_mkdir_p( $dir ) ) {
		return null;
	}
	// Nobody may fetch half-uploaded files from the web.
	if ( ! file_exists( $dir . '/.htaccess' ) ) {
		@file_put_contents( $dir . '/.htaccess', "Require all denied\nDeny from all\n" ); // phpcs:ignore
		@file_put_contents( $dir . '/index.php', "<?php\n// Silence.\n" ); // phpcs:ignore
	}
	return $dir;
}

/**
 * Removes pieces of uploads that were abandoned more than a day ago.
 *
 * @param string $dir Folder.
 */
function recital_live_incoming_tidy( $dir ) {
	foreach ( (array) glob( $dir . '/*.part' ) as $f ) {
		if ( $f && filemtime( $f ) < time() - DAY_IN_SECONDS ) {
			@unlink( $f ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
			@unlink( preg_replace( '/\.part$/', '.json', $f ) ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
		}
	}
}

/**
 * True for music and video file names WordPress accepts.
 *
 * @param string $name File name.
 * @return bool
 */
function recital_live_media_ok( $name ) {
	$ft = wp_check_filetype( $name );
	return ! empty( $ft['type'] ) && ( 0 === strpos( $ft['type'], 'audio/' ) || 0 === strpos( $ft['type'], 'video/' ) );
}

/**
 * POST /admin/upload: one piece of a file. Headers: X-RL-Upload (an id the browser made), X-RL-Offset (where
 * this piece starts), X-RL-Total (the whole size), X-RL-Name (file name). The body is the bytes.
 * A piece that doesn't start where the last one ended gets 409 with { received }, so the browser can resume.
 * The last piece turns the file into a Media Library item and answers with its details.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response|WP_Error
 */
function recital_live_rest_upload( $request ) {
	$uid    = (string) $request->get_header( 'x_rl_upload' );
	$offset = (int) $request->get_header( 'x_rl_offset' );
	$total  = (int) $request->get_header( 'x_rl_total' );
	$name   = sanitize_file_name( rawurldecode( (string) $request->get_header( 'x_rl_name' ) ) );
	$show   = (int) $request->get_param( 'show' );
	if ( ! preg_match( '/^[A-Za-z0-9]{16,40}$/', $uid ) || $total <= 0 || $offset < 0 || '' === $name ) {
		return new WP_Error( 'recital_bad_upload', __( 'The upload was not understood. Try again.', 'recital-live' ), array( 'status' => 400 ) );
	}
	if ( ! recital_live_media_ok( $name ) ) {
		return new WP_Error( 'recital_bad_type', __( 'Only music and video files can be added (for example MP3, WAV, M4A or MP4).', 'recital-live' ), array( 'status' => 415 ) );
	}
	$dir = recital_live_incoming_dir();
	if ( ! $dir ) {
		return new WP_Error( 'recital_no_uploads', __( 'The uploads folder can\'t be written to.', 'recital-live' ), array( 'status' => 500 ) );
	}
	$part = $dir . '/' . $uid . '.part';
	if ( 0 === $offset ) {
		recital_live_incoming_tidy( $dir );
	}
	clearstatcache( true, $part );
	$have = file_exists( $part ) ? (int) filesize( $part ) : 0;
	if ( $offset !== $have ) {
		return recital_live_response(
			array(
				'code'     => 'recital_offset',
				'received' => $have,
			),
			409
		);
	}
	$body = (string) $request->get_body();
	if ( strlen( $body ) > RECITAL_LIVE_CHUNK + 1024 || $have + strlen( $body ) > $total ) {
		return new WP_Error( 'recital_too_big', __( 'That piece of the upload is too big.', 'recital-live' ), array( 'status' => 413 ) );
	}
	if ( false === @file_put_contents( $part, $body, FILE_APPEND | LOCK_EX ) ) { // phpcs:ignore
		return new WP_Error( 'recital_write', __( 'The site ran out of room or can\'t save files.', 'recital-live' ), array( 'status' => 507 ) );
	}
	clearstatcache( true, $part );
	$have = (int) filesize( $part );
	if ( $have < $total ) {
		return recital_live_response(
			array(
				'ok'       => true,
				'received' => $have,
			)
		);
	}
	// The last piece: into the Media Library.
	$sha = hash_file( 'sha256', $part );
	if ( ! function_exists( 'media_handle_sideload' ) ) {
		require_once ABSPATH . 'wp-admin/includes/file.php';
		require_once ABSPATH . 'wp-admin/includes/media.php';
		require_once ABSPATH . 'wp-admin/includes/image.php';
	}
	$att = media_handle_sideload(
		array(
			'name'     => $name,
			'tmp_name' => $part,
			'size'     => $have,
			'error'    => 0,
		),
		$show > 0 ? $show : 0
	);
	if ( is_wp_error( $att ) ) {
		@unlink( $part ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
		return new WP_Error( 'recital_sideload', $att->get_error_message(), array( 'status' => 500 ) );
	}
	$path = get_attached_file( $att );
	if ( $path && file_exists( $path ) && (int) filesize( $path ) === $have ) {
		update_post_meta( $att, '_rl_sha256', $have . ':' . (int) filemtime( $path ) . ':' . $sha );
	}
	if ( file_exists( $part ) ) {
		@unlink( $part ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
	}
	return recital_live_response(
		array(
			'ok'       => true,
			'received' => $have,
			'done'     => true,
			'file'     => recital_live_pl_file_label( $att ),
			'sha256'   => $sha,
		)
	);
}

/* ---------- REST routes ---------- */

add_action( 'rest_api_init', 'recital_live_pl_routes' );

/**
 * Routes for the editor (signed-in users) and for the desktop app (desktop key).
 */
function recital_live_pl_routes() {
	$ns   = 'recital-live/v1';
	$slug = '(?P<slug>[^/]+)';
	$id   = '(?P<id>\d+)';

	register_rest_route(
		$ns,
		'/shows/' . $slug . '/playlist',
		array(
			'methods'             => 'GET',
			'callback'            => 'recital_live_rest_get_playlist',
			'permission_callback' => 'recital_live_rest_check_key',
		)
	);
	register_rest_route(
		$ns,
		'/shows/' . $slug . '/playlist/cues',
		array(
			'methods'             => 'POST',
			'callback'            => 'recital_live_rest_post_cues',
			'permission_callback' => 'recital_live_rest_check_key',
		)
	);
	register_rest_route(
		$ns,
		'/admin/shows/' . $id . '/playlist',
		array(
			'methods'             => 'GET',
			'callback'            => 'recital_live_rest_admin_get',
			'permission_callback' => 'recital_live_rest_can_edit',
		)
	);
	register_rest_route(
		$ns,
		'/admin/shows/' . $id . '/playlist',
		array(
			'methods'             => 'POST',
			'callback'            => 'recital_live_rest_admin_save',
			'permission_callback' => 'recital_live_rest_can_edit',
		)
	);
	register_rest_route(
		$ns,
		'/admin/shows/' . $id . '/publish',
		array(
			'methods'             => 'POST',
			'callback'            => 'recital_live_rest_admin_publish',
			'permission_callback' => 'recital_live_rest_can_edit',
		)
	);
	register_rest_route(
		$ns,
		'/admin/upload',
		array(
			'methods'             => 'POST',
			'callback'            => 'recital_live_rest_upload',
			'permission_callback' => function ( $request ) {
				$show = (int) $request->get_param( 'show' );
				return current_user_can( 'upload_files' ) && ( ! $show || current_user_can( 'edit_post', $show ) );
			},
		)
	);
}

/**
 * Signed-in users who may edit the show.
 *
 * @param WP_REST_Request $request Request.
 * @return bool|WP_Error
 */
function recital_live_rest_can_edit( $request ) {
	$post = get_post( (int) $request['id'] );
	if ( ! $post || 'recital_show' !== $post->post_type ) {
		return new WP_Error( 'recital_no_show', __( 'There is no show with that name on this site.', 'recital-live' ), array( 'status' => 404 ) );
	}
	return current_user_can( 'edit_post', $post->ID );
}

/**
 * Everything the editor shows: the draft, file names, whether it's published and the history.
 *
 * @param int $post_id Show ID.
 * @return array
 */
function recital_live_pl_editor_state( $post_id ) {
	$draft = recital_live_pl_draft( $post_id );
	$files = array();
	foreach ( recital_live_pl_file_ids( $draft ) as $fid ) {
		$label = recital_live_pl_file_label( $fid );
		if ( $label ) {
			$files[ (string) $fid ] = $label;
		}
	}
	$pub = recital_live_pl_get( $post_id, '_rl_pl_pub' );
	return array(
		'draft'        => $draft,
		'files'        => (object) $files,
		'rev'          => recital_live_pl_rev( $post_id ),
		'published_at' => $pub && isset( $pub['published_at'] ) ? $pub['published_at'] : null,
		'dirty'        => recital_live_pl_dirty( $post_id ),
		'history'      => array_slice( recital_live_pl_history( $post_id ), 0, 10 ),
		'synced_rev'   => (int) get_post_meta( $post_id, '_rl_pl_desk_rev', true ),
	);
}

/**
 * GET /admin/shows/{id}/playlist.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response
 */
function recital_live_rest_admin_get( $request ) {
	return recital_live_response( recital_live_pl_editor_state( (int) $request['id'] ) );
}

/**
 * POST /admin/shows/{id}/playlist { draft }: saves the draft.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response|WP_Error
 */
function recital_live_rest_admin_save( $request ) {
	$body = json_decode( (string) $request->get_body(), true );
	if ( ! is_array( $body ) || ! isset( $body['draft'] ) || ! is_array( $body['draft'] ) ) {
		return new WP_Error( 'recital_bad_json', __( 'The playlist was not understood.', 'recital-live' ), array( 'status' => 400 ) );
	}
	$id = (int) $request['id'];
	recital_live_pl_save_draft( $id, $body['draft'] );
	return recital_live_response( recital_live_pl_editor_state( $id ) );
}

/**
 * POST /admin/shows/{id}/publish (optionally with { draft } to save first).
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response
 */
function recital_live_rest_admin_publish( $request ) {
	$id   = (int) $request['id'];
	$body = json_decode( (string) $request->get_body(), true );
	if ( is_array( $body ) && isset( $body['draft'] ) && is_array( $body['draft'] ) ) {
		recital_live_pl_save_draft( $id, $body['draft'] );
	}
	$r = recital_live_pl_publish( $id );
	return recital_live_response( array_merge( $r, array( 'state' => recital_live_pl_editor_state( $id ) ) ) );
}

/**
 * GET /shows/{slug}/playlist (desktop key): the published playlist, with the publish history.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response|WP_Error
 */
function recital_live_rest_get_playlist( $request ) {
	$post_id = (int) $request->get_param( '_rl_post_id' );
	$doc     = recital_live_pl_get( $post_id, '_rl_pl_pub' );
	if ( ! $doc ) {
		return new WP_Error( 'recital_no_playlist', __( 'This show has no playlist yet. In WordPress, add songs to the show and click "Publish to the show player".', 'recital-live' ), array( 'status' => 404 ) );
	}
	$doc['files']   = (object) ( isset( $doc['files'] ) ? $doc['files'] : array() );
	$doc['history'] = array_slice( recital_live_pl_history( $post_id ), 0, 10 );
	// The desk said which revision it has, so the editor can show "The show player is up to date".
	$have = (int) $request->get_param( 'have' );
	if ( $have > 0 ) {
		update_post_meta( $post_id, '_rl_pl_desk_rev', (string) min( $have, (int) $doc['rev'] ) );
	}
	return recital_live_response( $doc );
}

/**
 * POST /shows/{slug}/playlist/cues { rev, items: { item id: [cues] } } (desktop key).
 * The desk must have the latest revision (409 otherwise), so it never overwrites changes it hasn't seen.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response|WP_Error
 */
function recital_live_rest_post_cues( $request ) {
	$post_id = (int) $request->get_param( '_rl_post_id' );
	$body    = json_decode( (string) $request->get_body(), true );
	if ( strlen( (string) $request->get_body() ) > RECITAL_LIVE_MAX_BYTES || ! is_array( $body ) || ! isset( $body['items'] ) || ! is_array( $body['items'] ) ) {
		return new WP_Error( 'recital_bad_json', __( 'The cues were not understood.', 'recital-live' ), array( 'status' => 400 ) );
	}
	if ( ! recital_live_pl_get( $post_id, '_rl_pl_pub' ) ) {
		return new WP_Error( 'recital_no_playlist', __( 'This show has no playlist yet.', 'recital-live' ), array( 'status' => 404 ) );
	}
	$rev = recital_live_pl_rev( $post_id );
	if ( ! isset( $body['rev'] ) || (int) $body['rev'] !== $rev ) {
		return recital_live_response(
			array(
				'code'    => 'recital_old_rev',
				'message' => __( 'The website has newer changes. Review them in the show player first.', 'recital-live' ),
				'rev'     => $rev,
			),
			409
		);
	}
	$r = recital_live_pl_desk_cues( $post_id, $body['items'] );
	update_post_meta( $post_id, '_rl_pl_desk_rev', (string) $r['rev'] );
	return recital_live_response( array_merge( array( 'ok' => true ), $r ) );
}
