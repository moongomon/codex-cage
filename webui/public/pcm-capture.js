// A 24 kHz AudioContext resamples microphone input before this processor.
class Capture extends AudioWorkletProcessor{
  samples=new Float32Array(2048);
  offset=0;
  process(inputs){
    const mono=inputs[0]?.[0];
    if(mono)for(const sample of mono){
      this.samples[this.offset++]=sample;
      if(this.offset===this.samples.length){
        this.port.postMessage(this.samples);
        this.offset=0;
      }
    }
    return true;
  }
}
registerProcessor('cage-capture',Capture);
