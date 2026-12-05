// opus_encoder_ctl and opus_decoder_ctl are C variadic functions, which Swift can't call,
// and their OPUS_SET_ and OPUS_GET_ macros aren't imported either. These wrappers take
// the request number (OPUS_SET_BITRATE_REQUEST and the rest, which Swift does see) and
// one 32-bit value, which covers every setting RFC 0002 asks for (#303).
#ifndef POPSRADIO_OPUS_CONTROL_H
#define POPSRADIO_OPUS_CONTROL_H

#include <opus.h>

/// opus_encoder_ctl(st, request, value) for an OPUS_SET_ request. Returns OPUS_OK or an error.
int popsradio_opus_encoder_set(OpusEncoder *st, int request, opus_int32 value);
/// opus_encoder_ctl(st, request, &value) for an OPUS_GET_ request.
int popsradio_opus_encoder_get(OpusEncoder *st, int request, opus_int32 *value);
/// opus_decoder_ctl(st, request, &value) for an OPUS_GET_ request.
int popsradio_opus_decoder_get(OpusDecoder *st, int request, opus_int32 *value);

#endif
