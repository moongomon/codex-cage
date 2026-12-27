// The AudioContext resamples to 24 kHz for live calls or 16 kHz for dictation.
class Capture extends AudioWorkletProcessor{
  constructor(options){
    super();
    this.samples=new Float32Array(options?.processorOptions?.blockSize||2048);
  }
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
